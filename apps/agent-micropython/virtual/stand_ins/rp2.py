"""BOOTSEL on a virtual board is never pressed, so its bootloader always runs a slot."""


def bootsel_button():
    return 0
