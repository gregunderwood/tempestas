"""The board's clock: 1970 at power-on, as the Pico's is, then the environment's clock once ntptime sets it.

It runs at 1x between readings of the world's clock, so a faster world is not followed yet.
"""

import _thread
import sys

saved_module_path = sys.path
# With no module path, this import finds the firmware's own time module rather than this file.
sys.path = []
try:
    import time as firmware_time
finally:
    sys.path = saved_module_path

import world_wiring  # noqa: E402

sleep = firmware_time.sleep
sleep_ms = firmware_time.sleep_ms
sleep_us = firmware_time.sleep_us
ticks_ms = firmware_time.ticks_ms
ticks_us = firmware_time.ticks_us
ticks_cpu = firmware_time.ticks_cpu
ticks_add = firmware_time.ticks_add
ticks_diff = firmware_time.ticks_diff
mktime = firmware_time.mktime

NANOSECONDS_PER_SECOND = 1000000000
# As often as every other process in a virtual environment reads the world's clock.
FOLLOW_INTERVAL_MILLISECONDS = 5000
SECONDS_PER_MINUTE = 60
SECONDS_PER_HOUR = 3600
SECONDS_PER_DAY = 86400
ISO_DATE_TIME_LENGTH = len("2026-01-01T00:00:00")
UTC_DESIGNATOR = "Z"
OFFSET_LENGTH = len("+00:00")
YEARS_PER_ERA = 400
DAYS_PER_ERA = 146097
DAYS_FROM_YEAR_ZERO_MARCH_TO_EPOCH = 719468
MARCH = 3
MONTHS_FROM_MARCH_TO_DECEMBER = 9


def read_host_seconds():
    return firmware_time.time_ns() // NANOSECONDS_PER_SECOND


power_on_host_seconds = read_host_seconds()
# Held in a list so the follower thread and the agent share one value without a global statement.
world_minus_host_seconds = []


def time():
    # Whole seconds, as the board's time() returns: its floats are 32-bit and would step by 128 s.
    if not world_minus_host_seconds:
        return read_host_seconds() - power_on_host_seconds
    return read_host_seconds() + world_minus_host_seconds[0]


def time_ns():
    return time() * NANOSECONDS_PER_SECOND


def gmtime(seconds=None):
    return firmware_time.gmtime(time() if seconds is None else seconds)


def localtime(seconds=None):
    # The board has no time zone, so its local time is UTC.
    return gmtime(seconds)


def set_from_the_environment():
    """What ntptime.settime() does on a virtual board: raises OSError when the world cannot be read."""
    is_first_setting = not world_minus_host_seconds
    read_the_world_clock()
    if is_first_setting:
        _thread.start_new_thread(follow_the_world_clock, ())


def read_the_world_clock():
    world_seconds = parse_world_time(world_wiring.get_from_world("/clock")["sim_time"])
    offset = world_seconds - read_host_seconds()
    if world_minus_host_seconds:
        world_minus_host_seconds[0] = offset
    else:
        world_minus_host_seconds.append(offset)


def follow_the_world_clock():
    while True:
        sleep_ms(FOLLOW_INTERVAL_MILLISECONDS)
        try:
            read_the_world_clock()
        except (OSError, KeyError, ValueError) as error:
            print("could not read the world's clock; keeping the last one: %r" % error)


def parse_world_time(text):
    """Whole epoch seconds for an ISO-8601 time with a Z or ±HH:MM offset, such as Python's isoformat()."""
    date_time, offset_seconds = split_offset(text)
    year, month, day = [int(part) for part in date_time[:10].split("-")]
    hour, minute, second = [int(part) for part in date_time[11:ISO_DATE_TIME_LENGTH].split(":")]
    days = count_days_since_epoch(year, month, day)
    local_seconds = days * SECONDS_PER_DAY + hour * SECONDS_PER_HOUR + minute * SECONDS_PER_MINUTE + second
    return local_seconds - offset_seconds


def split_offset(text):
    if text.endswith(UTC_DESIGNATOR):
        return text[:-1], 0
    offset = text[-OFFSET_LENGTH:]
    if offset[0] not in "+-" or offset[3] != ":":
        raise ValueError("no UTC offset on %r" % text)
    magnitude = int(offset[1:3]) * SECONDS_PER_HOUR + int(offset[4:6]) * SECONDS_PER_MINUTE
    return text[:-OFFSET_LENGTH], -magnitude if offset[0] == "-" else magnitude


def count_days_since_epoch(year, month, day):
    # Howard Hinnant's days_from_civil, as device/iso_time.py uses; the stand-ins never import device code.
    shifted_year = year - 1 if month < MARCH else year
    era = shifted_year // YEARS_PER_ERA
    year_of_era = shifted_year - era * YEARS_PER_ERA
    shifted_month = month - MARCH if month >= MARCH else month + MONTHS_FROM_MARCH_TO_DECEMBER
    day_of_year = (153 * shifted_month + 2) // 5 + day - 1
    day_of_era = year_of_era * 365 + year_of_era // 4 - year_of_era // 100 + day_of_year
    return era * DAYS_PER_ERA + day_of_era - DAYS_FROM_YEAR_ZERO_MARCH_TO_EPOCH
