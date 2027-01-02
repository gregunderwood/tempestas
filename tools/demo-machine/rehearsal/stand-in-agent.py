"""Stands in for the agent on the rehearsal machine: drives its relay lines off, then answers systemd until it is stopped."""

import os
import signal
import socket
import sys
import time
import tomllib
from pathlib import Path

# lay-out-machine.sh makes it; like a board's pins, it starts afresh with the machine.
PINS_FOLDER = Path("/dev/stand-in-pins")
# Written by a rehearsal: the level the first line is left at when the agent stops, and how long stopping takes.
LEVEL_AT_STOP_FILE = PINS_FOLDER / "level-at-stop"
SECONDS_TO_STOP_FILE = PINS_FOLDER / "seconds-to-stop"
OFF_LEVEL = "hi"
WATCHDOG_BEAT_SECONDS = 10


def main() -> None:
    with open(sys.argv[sys.argv.index("--config") + 1], "rb") as settings_file:
        pins = tomllib.load(settings_file)["gpio"]["lines"]
    for pin in pins:
        drive(pin, OFF_LEVEL)
    signal.signal(signal.SIGTERM, lambda _signal, _frame: stop(pins))
    tell_systemd("READY=1")
    while True:
        tell_systemd("WATCHDOG=1")
        time.sleep(WATCHDOG_BEAT_SECONDS)


# As measured on a real board, a stopped agent leaves its lines at their last level.
def stop(pins: list[int]) -> None:
    if SECONDS_TO_STOP_FILE.exists():
        time.sleep(float(SECONDS_TO_STOP_FILE.read_text()))
    if LEVEL_AT_STOP_FILE.exists():
        drive(pins[0], LEVEL_AT_STOP_FILE.read_text().strip())
    sys.exit(0)


def drive(pin: int, level: str) -> None:
    (PINS_FOLDER / str(pin)).write_text(level)


def tell_systemd(message: str) -> None:
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify_socket:
        notify_socket.sendto(message.encode(), os.environ["NOTIFY_SOCKET"])


if __name__ == "__main__":
    main()
