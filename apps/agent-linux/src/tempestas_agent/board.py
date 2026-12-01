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
ONE_WIRE_DEVICES = "/sys/bus/w1/devices"
ONE_WIRE_MASTER_PREFIX = "w1_bus_master"
BOOT_CONFIG_FILES = ("/boot/firmware/config.txt", "/boot/config.txt")
ONE_WIRE_OVERLAY = re.compile(r"^\s*dtoverlay\s*=\s*w1-gpio\b(?P<parameters>[^#]*)")
ANY_OVERLAY = re.compile(r"^\s*dtoverlay\s*=")
OVERLAY_PARAMETERS = re.compile(r"^\s*dtparam\s*=(?P<parameters>[^#]*)")
GPIO_PIN_PARAMETER = re.compile(r"(?:^|,)\s*gpiopin\s*=\s*(?P<pin>\d+)")
SENSORS_ON_I2C = ("scd4x",)
SENSORS_ON_ONE_WIRE = ("ds18b20",)
I2C_REASON = "it carries the I2C bus"
ONE_WIRE_REASON = "it carries the 1-wire bus"


@dataclass(frozen=True)
class BoardPaths:
    i2c_device: str = I2C_DEVICE
    one_wire_devices: str = ONE_WIRE_DEVICES
    boot_config_files: tuple[str, ...] = BOOT_CONFIG_FILES


THIS_BOARD = BoardPaths()


def read_reserved_pins(sensor_kind: str, paths: BoardPaths = THIS_BOARD) -> dict[int, str]:
    """The bus pins in use now, and those the sensor will need once its bus is turned on."""
    reserved: dict[int, str] = {}
    if Path(paths.i2c_device).exists() or sensor_kind in SENSORS_ON_I2C:
        for pin in I2C_PINS:
            reserved[pin] = I2C_REASON
    if has_one_wire_master(paths.one_wire_devices) or sensor_kind in SENSORS_ON_ONE_WIRE:
        reserved[read_one_wire_pin(paths.boot_config_files)] = ONE_WIRE_REASON
    return reserved


def has_one_wire_master(one_wire_devices: str) -> bool:
    directory = Path(one_wire_devices)
    if not directory.is_dir():
        return False
    return any(entry.name.startswith(ONE_WIRE_MASTER_PREFIX) for entry in directory.iterdir())


def read_one_wire_pin(boot_config_files: tuple[str, ...]) -> int:
    for boot_config_file in boot_config_files:
        try:
            boot_config = Path(boot_config_file).read_text()
        except OSError:
            continue
        pin = find_one_wire_pin(boot_config.splitlines())
        if pin is not None:
            return pin
    return DEFAULT_ONE_WIRE_PIN


def find_one_wire_pin(boot_config_lines: list[str]) -> int | None:
    """The first w1-gpio overlay's pin, given on its own line or a dtparam line after it."""
    for index, line in enumerate(boot_config_lines):
        overlay = ONE_WIRE_OVERLAY.match(line)
        if overlay is None:
            continue
        pin = GPIO_PIN_PARAMETER.search(overlay.group("parameters"))
        if pin is not None:
            return int(pin.group("pin"))
        return read_following_gpio_pin(boot_config_lines[index + 1 :])
    return None


def read_following_gpio_pin(following_lines: list[str]) -> int:
    # A dtparam sets the overlay loaded last, until the next dtoverlay line.
    for line in following_lines:
        if ANY_OVERLAY.match(line):
            break
        parameters = OVERLAY_PARAMETERS.match(line)
        pin = GPIO_PIN_PARAMETER.search(parameters.group("parameters")) if parameters else None
        if pin is not None:
            return int(pin.group("pin"))
    return DEFAULT_ONE_WIRE_PIN


def explain_pin_refusal(pin: int, reserved_pins: dict[int, str]) -> str | None:
    if pin not in HEADER_PINS:
        return f"BCM {pin} is not a GPIO on the 40-pin header (BCM 2 to 27)"
    reason = reserved_pins.get(pin)
    return f"BCM {pin}: {reason}" if reason else None
