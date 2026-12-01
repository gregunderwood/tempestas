"""The pins on this board a configuration from the leader may not claim, and why."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

# BCM 0 and 1 carry the HAT ID EEPROM; 28 and up are not on the 40-pin header.
HEADER_PINS = range(2, 28)
I2C_PINS = (2, 3)
DEFAULT_ONE_WIRE_PIN = 4
I2C_DEVICE = "/dev/i2c-1"
ONE_WIRE_MASTER = "/sys/bus/w1/devices/w1_bus_master1"
BOOT_CONFIG_FILES = ("/boot/firmware/config.txt", "/boot/config.txt")
ONE_WIRE_OVERLAY = re.compile(r"^\s*dtoverlay\s*=\s*w1-gpio\b(?P<parameters>[^#]*)", re.MULTILINE)
GPIO_PIN_PARAMETER = re.compile(r",\s*gpiopin\s*=\s*(?P<pin>\d+)")


@dataclass(frozen=True)
class BoardPaths:
    i2c_device: str = I2C_DEVICE
    one_wire_master: str = ONE_WIRE_MASTER
    boot_config_files: tuple[str, ...] = BOOT_CONFIG_FILES


THIS_BOARD = BoardPaths()


def read_reserved_pins(paths: BoardPaths = THIS_BOARD) -> dict[int, str]:
    reserved: dict[int, str] = {}
    if Path(paths.i2c_device).exists():
        for pin in I2C_PINS:
            reserved[pin] = "it carries the I2C bus, which is on"
    if Path(paths.one_wire_master).exists():
        reserved[read_one_wire_pin(paths.boot_config_files)] = (
            "it carries the 1-wire bus, which is on"
        )
    return reserved


def read_one_wire_pin(boot_config_files: tuple[str, ...]) -> int:
    for boot_config_file in boot_config_files:
        try:
            boot_config = Path(boot_config_file).read_text()
        except OSError:
            continue
        overlay = ONE_WIRE_OVERLAY.search(boot_config)
        if overlay is None:
            continue
        pin = GPIO_PIN_PARAMETER.search(overlay.group("parameters"))
        return int(pin.group("pin")) if pin else DEFAULT_ONE_WIRE_PIN
    return DEFAULT_ONE_WIRE_PIN


def explain_pin_refusal(pin: int, reserved_pins: dict[int, str]) -> str | None:
    if pin not in HEADER_PINS:
        return f"BCM {pin} is not a GPIO on the 40-pin header (BCM 2 to 27)"
    reason = reserved_pins.get(pin)
    return f"BCM {pin}: {reason}" if reason else None
