"""What config.txt says about the header, and the block of it tempestas owns; see docs/Safety.md."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from .board import (
    ANY_OVERLAY,
    GPIO_PIN_PARAMETER,
    I2C_PINS,
    ONE_WIRE_OVERLAY,
    OVERLAY_PARAMETERS,
    read_following_gpio_pin,
)

BLOCK_START = "# BEGIN tempestas board settings: change them from the node's page"
BLOCK_END = "# END tempestas board settings"
MARKER_WORDS = re.compile(r"^#\s*(BEGIN|END)\s+tempestas board settings\b", re.IGNORECASE)
ALL_MODELS_FILTER = "[all]"
I2C_LINE = "dtparam=i2c_arm=on"
# Every byte is one character, so whatever the file holds is written back as it was.
BOOT_FILE_ENCODING = "latin-1"

ANY_FILTER = re.compile(r"^\[(?P<name>[^\]]*)\]")
INCLUDE_LINE = re.compile(r"^include\s", re.IGNORECASE)
DEVICE_TREE_PARAMETERS = re.compile(r"^dtparam\s*=(?P<parameters>[^#]*)")
I2C_PARAMETERS = ("i2c_arm", "i2c", "i2c1")
SWITCHED_OFF_VALUES = ("off", "no", "false", "0")
GPIO_LINE_START = re.compile(r"^gpio\s*=")
GPIO_LINE = re.compile(r"^gpio\s*=\s*(?P<pins>[\d,\s-]+?)\s*=\s*(?P<options>[a-z0-9,\s]+)$")
PIN_RANGE = re.compile(r"^(?P<first>\d{1,2})(?:-(?P<last>\d{1,2}))?$")
OUTPUT_OPTION = "op"
PULL_OPTIONS = frozenset({"pu", "pd", "pn"})
LEVEL_OPTIONS = {"dl": 0, "dh": 1}
OPTION_OF_LEVEL = {level: option for option, level in LEVEL_OPTIONS.items()}
LEVEL_NAMES = {0: "low", 1: "high"}

OWN_ONE_WIRE_LINE = re.compile(r"^dtoverlay=w1-gpio,gpiopin=(?P<pin>\d{1,2})$")
OWN_BOOT_LEVEL_LINE = re.compile(r"^gpio=(?P<pin>\d{1,2})=op,(?P<option>dl|dh)$")
QUOTED_LINE_LIMIT = 80


class BoardSettingsRefused(ValueError):
    """These settings will not be written, and the boot file stays as it is."""


@dataclass(frozen=True)
class BoardSettings:
    is_i2c_on: bool = False
    one_wire_pin: int | None = None
    # Claimed line -> the level it is held at while the board boots, its failsafe level.
    boot_levels: dict[int, int] = field(default_factory=dict)


@dataclass(frozen=True)
class BootFile:
    """config.txt cut at tempestas's block, which is None when the file has none."""

    lines_before: tuple[str, ...]
    block: tuple[str, ...] | None = None
    lines_after: tuple[str, ...] = ()


@dataclass(frozen=True)
class HandSetLine:
    text: str
    applies_to_every_board: bool
    is_after_the_block: bool
    # How many filters come before the line: lines that share a count apply to the same boards.
    filter_section: int


@dataclass(frozen=True)
class HandSetI2c:
    """The line that leaves I2C on, and those that may switch it on or off on some boards."""

    on_line: HandSetLine | None = None
    filtered_on_line: HandSetLine | None = None
    off_after_the_block: HandSetLine | None = None


@dataclass(frozen=True)
class HandSetOneWire:
    line: HandSetLine
    pin: int


@dataclass(frozen=True)
class HandSetPins:
    line: HandSetLine
    pins: tuple[int, ...]
    is_output: bool
    # None unless the line is sure to hold one: an option such as a later "ip" may undo it.
    level: int | None


@dataclass(frozen=True)
class HandSetBoard:
    """What the lines outside the block ask for, which tempestas never changes."""

    i2c: HandSetI2c
    one_wire: tuple[HandSetOneWire, ...]
    one_wire_pin_moves: tuple[HandSetOneWire, ...]
    pins: tuple[HandSetPins, ...]

    @property
    def is_i2c_on(self) -> bool:
        return self.i2c.on_line is not None

    @property
    def one_wire_pin(self) -> int | None:
        return next(
            (bus.pin for bus in self.one_wire if bus.line.applies_to_every_board),
            None,
        )

    @property
    def boot_levels(self) -> dict[int, int]:
        named_levels = {
            pin: hand_set.level
            for hand_set in self.pins
            if hand_set.line.applies_to_every_board and hand_set.level is not None
            for pin in hand_set.pins
        }
        return self.keep_undisputed_levels(named_levels)

    def keep_undisputed_levels(self, levels: dict[int, int]) -> dict[int, int]:
        """Without those another line by hand, filtered or not, sets to anything else."""
        return {
            pin: level
            for pin, level in levels.items()
            if all(hand_set.level == level for hand_set in self.pins if pin in hand_set.pins)
        }

    def find_sure_levels(self, written_levels: dict[int, int]) -> dict[int, int]:
        """The levels these lines and tempestas's block are sure to hold between them."""
        hand_set_levels = {
            pin: level
            for pin, level in self.boot_levels.items()
            if written_levels.get(pin, level) == level
        }
        return {**hand_set_levels, **self.keep_undisputed_levels(written_levels)}


def render_boot_file(original: bytes, settings: BoardSettings) -> bytes:
    """The boot file with these settings in tempestas's block and every other byte kept."""
    boot_file = parse_boot_file(original)
    hand_set = read_hand_set_board(boot_file)
    refuse_conflicts(settings, hand_set)
    settings_lines = render_settings_lines(settings, hand_set)
    if boot_file.block is None and not settings_lines:
        return original
    block_lines = (BLOCK_START, ALL_MODELS_FILTER, *settings_lines, BLOCK_END)
    if boot_file.block is None:
        return append_block(original, block_lines)
    whole_file = (*boot_file.lines_before, *block_lines, *boot_file.lines_after)
    return "\n".join(whole_file).encode(BOOT_FILE_ENCODING)


def append_block(original: bytes, block_lines: tuple[str, ...]) -> bytes:
    needs_line_end = original != b"" and not original.endswith(b"\n")
    block = "".join(f"{line}\n" for line in block_lines).encode(BOOT_FILE_ENCODING)
    return original + (b"\n" if needs_line_end else b"") + block


def parse_boot_file(content: bytes) -> BootFile:
    lines = tuple(content.decode(BOOT_FILE_ENCODING).split("\n"))
    marker_indexes = [index for index, line in enumerate(lines) if MARKER_WORDS.match(line.strip())]
    if not marker_indexes:
        return BootFile(lines)
    has_one_whole_block = [lines[index].strip() for index in marker_indexes] == [
        BLOCK_START,
        BLOCK_END,
    ]
    if not has_one_whole_block:
        raise BoardSettingsRefused(
            "config.txt's tempestas markers are damaged or repeated: restore it from a backup, or "
            "remove every line from the first marker to the last"
        )
    start, end = marker_indexes
    block = tuple(line.strip() for line in lines[start + 1 : end])
    refuse_changed_block(block)
    return BootFile(lines[:start], block, lines[end + 1 :])


def refuse_changed_block(block: tuple[str, ...]) -> None:
    if not block or block[0] != ALL_MODELS_FILTER:
        raise BoardSettingsRefused(
            f"tempestas's block in config.txt no longer starts with {ALL_MODELS_FILTER}"
        )
    for line in block[1:]:
        if not is_own_settings_line(line):
            raise BoardSettingsRefused(
                f"{quote_line(line)} was added inside tempestas's block in config.txt: "
                "move it outside the markers"
            )


def is_own_settings_line(line: str) -> bool:
    return (
        line == I2C_LINE
        or OWN_ONE_WIRE_LINE.match(line) is not None
        or OWN_BOOT_LEVEL_LINE.match(line) is not None
    )


def read_block_settings(block: tuple[str, ...] | None) -> BoardSettings:
    """What a block asks for, whether from the file or from the record of the running boot."""
    lines = block or ()
    one_wire_pins = [
        int(match["pin"]) for line in lines if (match := OWN_ONE_WIRE_LINE.match(line))
    ]
    return BoardSettings(
        is_i2c_on=I2C_LINE in lines,
        one_wire_pin=one_wire_pins[0] if one_wire_pins else None,
        boot_levels={
            int(match["pin"]): LEVEL_OPTIONS[match["option"]]
            for line in lines
            if (match := OWN_BOOT_LEVEL_LINE.match(line))
        },
    )


def read_hand_set_board(boot_file: BootFile) -> HandSetBoard:
    lines = list_hand_set_lines(boot_file)
    refuse_included_files(lines)
    return HandSetBoard(
        i2c=find_hand_set_i2c(lines),
        one_wire=find_hand_set_one_wire(lines),
        one_wire_pin_moves=find_one_wire_pin_moves(lines),
        pins=tuple(read_hand_set_pins(line) for line in lines if GPIO_LINE_START.match(line.text)),
    )


def list_hand_set_lines(boot_file: BootFile) -> list[HandSetLine]:
    # The block ends on [all], so the lines after it start there too.
    return [
        *mark_filtered_lines(boot_file.lines_before, is_after_the_block=False),
        *mark_filtered_lines(boot_file.lines_after, is_after_the_block=True),
    ]


def mark_filtered_lines(lines: tuple[str, ...], is_after_the_block: bool) -> list[HandSetLine]:
    marked: list[HandSetLine] = []
    applies_to_every_board = True
    filter_section = 0
    for line in lines:
        text = line.strip()
        board_filter = ANY_FILTER.match(text)
        if board_filter is not None:
            applies_to_every_board = board_filter["name"].strip().lower() == "all"
            filter_section += 1
        elif text and not text.startswith("#"):
            marked.append(
                HandSetLine(text, applies_to_every_board, is_after_the_block, filter_section)
            )
    return marked


def refuse_included_files(lines: list[HandSetLine]) -> None:
    for line in lines:
        if INCLUDE_LINE.match(line.text):
            raise BoardSettingsRefused(
                f"config.txt has {quote_line(line.text)}, and what that file sets is not checked: "
                "put its lines in config.txt"
            )


def find_hand_set_i2c(lines: list[HandSetLine]) -> HandSetI2c:
    on_line: HandSetLine | None = None
    filtered_on_line: HandSetLine | None = None
    off_after_the_block: HandSetLine | None = None
    for line in lines:
        is_on = read_i2c_switch(line.text)
        if is_on is None:
            continue
        if not is_on and line.is_after_the_block:
            off_after_the_block = line
        if line.applies_to_every_board:
            on_line = line if is_on else None
            filtered_on_line = None
        elif is_on:
            filtered_on_line = line
    return HandSetI2c(on_line, filtered_on_line, off_after_the_block)


def read_i2c_switch(text: str) -> bool | None:
    match = DEVICE_TREE_PARAMETERS.match(text)
    if match is None:
        return None
    is_on: bool | None = None
    for parameter in match["parameters"].split(","):
        name, _, value = parameter.partition("=")
        if name.strip() in I2C_PARAMETERS:
            is_on = value.strip().lower() not in SWITCHED_OFF_VALUES
    return is_on


def find_hand_set_one_wire(lines: list[HandSetLine]) -> tuple[HandSetOneWire, ...]:
    texts = [line.text for line in lines]
    return tuple(
        HandSetOneWire(line, read_one_wire_pin_at(texts, index))
        for index, line in enumerate(lines)
        if ONE_WIRE_OVERLAY.match(line.text)
    )


def find_one_wire_pin_moves(lines: list[HandSetLine]) -> tuple[HandSetOneWire, ...]:
    """Pins given after the block to the overlay loaded last, which may be tempestas's own."""
    moves: list[HandSetOneWire] = []
    section_with_its_own_overlay: int | None = None
    for line in lines:
        if not line.is_after_the_block:
            continue
        if ANY_OVERLAY.match(line.text):
            if line.applies_to_every_board:
                break
            section_with_its_own_overlay = line.filter_section
        if line.filter_section == section_with_its_own_overlay:
            continue
        parameters = OVERLAY_PARAMETERS.match(line.text)
        pin = GPIO_PIN_PARAMETER.search(parameters["parameters"]) if parameters else None
        if pin is not None:
            moves.append(HandSetOneWire(line, int(pin["pin"])))
    return tuple(moves)


def read_one_wire_pin_at(texts: list[str], index: int) -> int:
    parameters = ONE_WIRE_OVERLAY.match(texts[index])["parameters"]
    pin = GPIO_PIN_PARAMETER.search(parameters)
    return int(pin["pin"]) if pin else read_following_gpio_pin(texts[index + 1 :])


def read_hand_set_pins(line: HandSetLine) -> HandSetPins:
    text = line.text.partition("#")[0].strip()
    match = GPIO_LINE.match(text)
    if match is None:
        raise build_unreadable_gpio_refusal(line)
    options = frozenset(option.strip() for option in match["options"].split(","))
    return HandSetPins(
        line=line,
        pins=read_pin_list(match["pins"], line),
        is_output=OUTPUT_OPTION in options,
        level=read_sure_level(options),
    )


def read_sure_level(options: frozenset[str]) -> int | None:
    return next(
        (
            level
            for option, level in LEVEL_OPTIONS.items()
            if options - PULL_OPTIONS == {OUTPUT_OPTION, option}
        ),
        None,
    )


def read_pin_list(pin_list: str, line: HandSetLine) -> tuple[int, ...]:
    pins: list[int] = []
    for entry in pin_list.split(","):
        pin_range = PIN_RANGE.match(entry.replace(" ", ""))
        if pin_range is None:
            raise build_unreadable_gpio_refusal(line)
        first = int(pin_range["first"])
        pins.extend(range(first, int(pin_range["last"] or first) + 1))
    return tuple(pins)


def build_unreadable_gpio_refusal(line: HandSetLine) -> BoardSettingsRefused:
    return BoardSettingsRefused(
        f"config.txt has {quote_line(line.text)}, which could not be read as a gpio line"
    )


def refuse_conflicts(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    refuse_disagreeing_i2c(settings, hand_set)
    refuse_disagreeing_one_wire(settings, hand_set)
    refuse_moved_one_wire(settings, hand_set)
    refuse_bus_on_a_claimed_line(settings, hand_set)
    refuse_filtered_bus_on_a_used_pin(settings, hand_set)
    refuse_disagreeing_levels(settings, hand_set)
    refuse_driven_bus_pins(settings, hand_set)


def refuse_disagreeing_i2c(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    if settings.is_i2c_on and hand_set.i2c.off_after_the_block is not None:
        raise build_hand_set_refusal(
            hand_set.i2c.off_after_the_block, "it turns I2C off again after tempestas's block"
        )


def refuse_disagreeing_one_wire(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    if settings.one_wire_pin is None:
        return
    for bus in hand_set.one_wire:
        if bus.pin != settings.one_wire_pin:
            raise build_hand_set_refusal(
                bus.line, f"1-wire is on BCM {bus.pin} there, not BCM {settings.one_wire_pin}"
            )
        if not bus.line.applies_to_every_board:
            raise build_hand_set_refusal(
                bus.line, "it is under a filter, so it may or may not turn 1-wire on here"
            )


def refuse_moved_one_wire(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    is_overlay_in_the_block = settings.one_wire_pin is not None and hand_set.one_wire_pin is None
    if not is_overlay_in_the_block:
        return
    for move in hand_set.one_wire_pin_moves:
        if move.pin != settings.one_wire_pin:
            raise build_hand_set_refusal(
                move.line,
                f"it moves tempestas's 1-wire from BCM {settings.one_wire_pin} to BCM {move.pin}",
            )


def refuse_bus_on_a_claimed_line(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    for pin, bus_name in list_bus_pins(settings, hand_set).items():
        if pin in settings.boot_levels:
            raise BoardSettingsRefused(f"BCM {pin} is a claimed line, but carries {bus_name}")


def refuse_filtered_bus_on_a_used_pin(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    """A filter may match this board, so a bus under one counts as on wherever that is worse."""
    pin_uses = {
        **list_bus_pins(settings, hand_set),
        **dict.fromkeys(settings.boot_levels, "a claimed line"),
    }
    for line, pin, bus_name in list_filtered_bus_pins(hand_set):
        pin_use = pin_uses.get(pin, bus_name)
        if pin_use != bus_name:
            raise build_hand_set_refusal(
                line,
                f"it is under a filter, so it may put {bus_name} on BCM {pin}, "
                f"which carries {pin_use}",
            )


def list_filtered_bus_pins(hand_set: HandSetBoard) -> list[tuple[HandSetLine, int, str]]:
    i2c_line = hand_set.i2c.filtered_on_line
    i2c_pins = [(i2c_line, pin, "I2C") for pin in I2C_PINS] if i2c_line is not None else []
    one_wire_pins = [
        (bus.line, bus.pin, "1-wire")
        for bus in hand_set.one_wire
        if not bus.line.applies_to_every_board
    ]
    return [*i2c_pins, *one_wire_pins]


def refuse_disagreeing_levels(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    for hand_set_pins in hand_set.pins:
        for pin in hand_set_pins.pins:
            level = settings.boot_levels.get(pin)
            if level is None:
                continue
            if hand_set_pins.level != level:
                raise build_hand_set_refusal(
                    hand_set_pins.line, describe_disagreeing_level(hand_set_pins, pin, level)
                )


def describe_disagreeing_level(hand_set_pins: HandSetPins, pin: int, cut_off_level: int) -> str:
    cut_off_name = LEVEL_NAMES[cut_off_level]
    if hand_set_pins.level is None:
        return f"it may not hold BCM {pin} {cut_off_name}, its cut-off level, while the Pi boots"
    return (
        f"it holds BCM {pin} {LEVEL_NAMES[hand_set_pins.level]} while the Pi boots, "
        f"and its cut-off level is {cut_off_name}"
    )


def refuse_driven_bus_pins(settings: BoardSettings, hand_set: HandSetBoard) -> None:
    bus_pins = list_bus_pins(settings, hand_set)
    for hand_set_pins in hand_set.pins:
        for pin in hand_set_pins.pins:
            if hand_set_pins.is_output and pin in bus_pins:
                raise build_hand_set_refusal(
                    hand_set_pins.line, f"it drives BCM {pin}, which carries {bus_pins[pin]}"
                )


def list_bus_pins(settings: BoardSettings, hand_set: HandSetBoard) -> dict[int, str]:
    bus_pins: dict[int, str] = {}
    if settings.is_i2c_on or hand_set.is_i2c_on:
        bus_pins.update(dict.fromkeys(I2C_PINS, "I2C"))
    one_wire_pin = settings.one_wire_pin or hand_set.one_wire_pin
    if one_wire_pin is None:
        return bus_pins
    if one_wire_pin in bus_pins:
        raise BoardSettingsRefused(f"BCM {one_wire_pin} cannot carry both I2C and 1-wire")
    return {**bus_pins, one_wire_pin: "1-wire"}


def build_hand_set_refusal(line: HandSetLine, reason: str) -> BoardSettingsRefused:
    return BoardSettingsRefused(
        f"config.txt has {quote_line(line.text)}, set by hand, which disagrees: {reason}"
    )


def quote_line(text: str) -> str:
    printable = "".join(character if character.isprintable() else "?" for character in text)
    return f'"{printable[:QUOTED_LINE_LIMIT]}"'


def render_settings_lines(settings: BoardSettings, hand_set: HandSetBoard) -> tuple[str, ...]:
    """Only what no hand-set line gives already, so nothing is ever set twice."""
    lines: list[str] = []
    if settings.is_i2c_on and not hand_set.is_i2c_on:
        lines.append(I2C_LINE)
    if settings.one_wire_pin is not None and hand_set.one_wire_pin is None:
        lines.append(f"dtoverlay=w1-gpio,gpiopin={settings.one_wire_pin}")
    lines.extend(
        f"gpio={pin}=op,{OPTION_OF_LEVEL[level]}"
        for pin, level in sorted(settings.boot_levels.items())
        if pin not in hand_set.boot_levels
    )
    return tuple(lines)
