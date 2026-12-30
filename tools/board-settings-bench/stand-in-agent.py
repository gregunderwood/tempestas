"""The packaged agent on a container's stand-in Pi: simulated relay lines, everything else its own."""

import sys

from tempestas_agent import gpio

PI_4_HEADER_CHIP = "pinctrl-bcm2711"


def build_simulated_lines(lines, _chip_label, is_simulated):
    return build_backend(lines, None, True)


build_backend = gpio.build
gpio.find_header_chip_label = lambda: PI_4_HEADER_CHIP
gpio.build = build_simulated_lines

# Imported after the stand-ins, which it would otherwise have copied the originals of.
from tempestas_agent.__main__ import main  # noqa: E402

sys.exit(main())
