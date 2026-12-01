"""DS18B20 probes pinned by ROM, read from the world: the wiring names the position each ROM reads."""

import binascii

import world_wiring
from onewire import OneWireError, crc8

SIXTEENTHS_PER_DEGREE = 16
TWO_BYTE_RANGE = 0x10000
LOW_BYTE_MASK = 0xFF
BITS_PER_BYTE = 8
# TH, TL, configuration (12-bit) and the three reserved bytes, as a probe at power-on holds them.
SCRATCHPAD_FIXED_BYTES = bytes((0x4B, 0x46, 0x7F, 0xFF, 0x0C, 0x10))


def build_rom(linux_id):
    family, serial_text = linux_id.split("-")
    serial_least_significant_first = bytes(reversed(binascii.unhexlify(serial_text)))
    without_crc = bytes((int(family, 16),)) + serial_least_significant_first
    return without_crc + bytes((crc8(without_crc),))


def encode_scratchpad(temperature_celsius):
    sixteenths = round(temperature_celsius * SIXTEENTHS_PER_DEGREE) % TWO_BYTE_RANGE
    without_crc = bytes((sixteenths & LOW_BYTE_MASK, sixteenths >> BITS_PER_BYTE)) + SCRATCHPAD_FIXED_BYTES
    return without_crc + bytes((crc8(without_crc),))


class DS18X20:
    def __init__(self, onewire):
        self.onewire = onewire
        self.positions_by_rom = {
            build_rom(linux_id): position
            for linux_id, position in world_wiring.read_wiring()["probes"].items()
        }
        self.temperatures_by_rom = {}

    def scan(self):
        return [bytearray(rom) for rom in self.positions_by_rom]

    def convert_temp(self):
        temperatures_by_rom = {}
        for rom, position in self.positions_by_rom.items():
            try:
                reading = world_wiring.get_from_world("/sensor?position=" + position)
            except OSError as error:
                raise OneWireError("the world did not answer for %s: %r" % (position, error)) from error
            temperatures_by_rom[rom] = reading["temperature_c"]
        self.temperatures_by_rom = temperatures_by_rom

    def read_scratch(self, rom):
        temperature = self.temperatures_by_rom.get(bytes(rom))
        if temperature is None:
            # What the firmware's driver raises for a probe that did not answer.
            raise Exception("CRC error")
        return bytearray(encode_scratchpad(temperature))
