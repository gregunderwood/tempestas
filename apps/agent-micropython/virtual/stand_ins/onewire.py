"""The 1-Wire bus on a virtual board: the probes on it are the world's, listed in the wiring."""

CRC_POLYNOMIAL_REFLECTED = 0x8C
BITS_PER_BYTE = 8


class OneWireError(Exception):
    pass


class OneWire:
    def __init__(self, pin):
        self.pin = pin


def crc8(data):
    # The Dallas/Maxim CRC every ROM and scratchpad ends with.
    crc = 0
    for byte in data:
        for bit_index in range(BITS_PER_BYTE):
            is_odd = (crc ^ (byte >> bit_index)) & 1
            crc >>= 1
            if is_odd:
                crc ^= CRC_POLYNOMIAL_REFLECTED
    return crc
