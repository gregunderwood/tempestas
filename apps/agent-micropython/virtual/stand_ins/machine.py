"""The RP2040's machine module, wired to the world: pins switch its relays, and a reset ends the process."""

import _thread
import time

import world_wiring

# node_runtime reads it, so the agent drives these pins only in a virtual environment.
IS_WIRED_TO_A_WORLD = True

# The registers the real board file reads back, kept as the chip keeps them.
GPIO_OUT_REGISTER = 0xD0000010
GPIO_OUTPUT_ENABLE_REGISTER = 0xD0000020
WATCHDOG_CONTROL_REGISTER = 0x40058000
WATCHDOG_ENABLE_BIT = 1 << 30
# The RP2040's longest watchdog timeout.
LONGEST_WATCHDOG_TIMEOUT_MILLISECONDS = 8388
WATCHDOG_CHECK_MILLISECONDS = 100
RELEASED_LINE_LEVEL = 1
NO_MODE = -1
NO_PERIOD = -1


class RegisterFile:
    def __init__(self):
        self.values_by_address = {}

    def __getitem__(self, address):
        return self.values_by_address.get(address, 0)

    def __setitem__(self, address, value):
        self.values_by_address[address] = value

    def set_bits(self, address, bits):
        self[address] = self[address] | bits

    def clear_bits(self, address, bits):
        self[address] = self[address] & ~bits


mem32 = RegisterFile()


def tell_the_world(pin, level):
    node_id = world_wiring.read_wiring()["nodeId"]
    try:
        world_wiring.post_to_world("/relay", {"node_id": node_id, "pin": pin, "level": level})
    except world_wiring.WorldUnreachable as error:
        # A real board's pin never fails, so a world outage must not use up a pending slot's boots.
        print("machine: the world missed pin %d at level %d: %s" % (pin, level, error))


class Pin:
    IN = 0
    OUT = 1
    OPEN_DRAIN = 2
    PULL_UP = 1
    PULL_DOWN = 2

    def __init__(self, number, mode=NO_MODE, pull=None, value=None):
        self.number = number
        if mode == Pin.OUT:
            self.drive(0 if value is None else value)
        elif mode == Pin.IN:
            self.release()

    def drive(self, level):
        tell_the_world(self.number, level)
        pin_bit = 1 << self.number
        if level:
            mem32.set_bits(GPIO_OUT_REGISTER, pin_bit)
        else:
            mem32.clear_bits(GPIO_OUT_REGISTER, pin_bit)
        mem32.set_bits(GPIO_OUTPUT_ENABLE_REGISTER, pin_bit)

    def release(self):
        # A released line lets the relay board's optocoupler go, which the world counts as level 1.
        tell_the_world(self.number, RELEASED_LINE_LEVEL)
        mem32.clear_bits(GPIO_OUTPUT_ENABLE_REGISTER, 1 << self.number)


def reset():
    world_wiring.end_process_as_a_reset()


class Timer:
    ONE_SHOT = 0
    PERIODIC = 1

    def __init__(self, mode=ONE_SHOT, period=NO_PERIOD, callback=None):
        if mode != Timer.ONE_SHOT:
            raise ValueError("only one-shot timers are wired to a virtual board")
        if period == NO_PERIOD or callback is None:
            raise ValueError("a virtual board's timer needs a period and a callback")
        self.is_cancelled = False
        _thread.start_new_thread(self.fire_after, (period, callback))

    def fire_after(self, period, callback):
        time.sleep_ms(period)
        if not self.is_cancelled:
            callback(self)

    def deinit(self):
        self.is_cancelled = True


class WDT:
    """Once armed it cannot be stopped, as on the chip, and a missed feed is a reset."""

    def __init__(self, watchdog_id=0, timeout=5000):
        if timeout > LONGEST_WATCHDOG_TIMEOUT_MILLISECONDS:
            raise ValueError(
                "the RP2040 watchdog waits at most %d ms" % LONGEST_WATCHDOG_TIMEOUT_MILLISECONDS
            )
        self.timeout = timeout
        self.last_fed_ticks = time.ticks_ms()
        mem32.set_bits(WATCHDOG_CONTROL_REGISTER, WATCHDOG_ENABLE_BIT)
        _thread.start_new_thread(self.watch, ())

    def feed(self):
        self.last_fed_ticks = time.ticks_ms()

    def watch(self):
        while True:
            time.sleep_ms(WATCHDOG_CHECK_MILLISECONDS)
            if time.ticks_diff(time.ticks_ms(), self.last_fed_ticks) > self.timeout:
                print("watchdog: not fed for %d ms, resetting the board" % self.timeout)
                world_wiring.end_process_as_a_reset()
