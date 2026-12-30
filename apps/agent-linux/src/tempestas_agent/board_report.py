"""What this board is and has on: its buses, its boot file and its probes, for the hello."""

from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path

from . import board
from .board import BusSettings
from .board_requests import (
    BOOT_FILE,
    BoardFolder,
    HelperStatus,
    RequestedAction,
    read_block_at_boot,
    read_boot_id,
    read_helper_status,
)
from .board_settings import (
    BoardSettings,
    BoardSettingsRefused,
    BootFile,
    parse_boot_file,
    read_block_settings,
    read_hand_set_board,
)
from .config import AgentConfig
from .ds18b20 import DS18B20_FAMILY_GLOB, ROM_PATTERN, SLAVE_FILE, W1_ROOT, parse_w1_slave
from .gpio import find_header_chip_label
from .node_config import sync_directory

log = logging.getLogger("tempestas.agent")

HELPER_ANSWER_WAIT_S = 60
HELPER_NEVER_ANSWERED = (
    "its helper has not answered: see journalctl -u tempestas-board-settings on the board"
)
PARTIAL_REQUEST_SUFFIX = ".partial"
PROBE_READ_INTERVAL_S = 10.0
# Each read holds the 1-wire bus for most of a second.
MAX_PROBES_READ = 16
# Smaller changes are the room's; a hand on the probe is several times this.
WARMED_BY_C = 0.5


class Bus:
    I2C = "i2c"
    ONE_WIRE = "one-wire"


@dataclass(frozen=True)
class FoundProbe:
    rom: str
    temperature_c: float | None

    def describe(self) -> dict:
        return {"rom": self.rom, "temperatureC": self.temperature_c}


@dataclass(frozen=True)
class BoardPlaces:
    folder: BoardFolder = field(default_factory=BoardFolder)
    boot_file: Path = BOOT_FILE
    buses: board.BoardPaths = board.THIS_BOARD
    one_wire_root: Path = Path(W1_ROOT)


@dataclass(frozen=True)
class BootFacts:
    """What config.txt asks for now, and what it asked for when this boot began."""

    hand_set_i2c: bool = False
    hand_set_one_wire_pin: int | None = None
    hand_set_levels: dict[int, int] = field(default_factory=dict)
    # Empty while the lines set by hand cannot be read, as any of them may undo a level.
    levels_at_boot: dict[int, int] = field(default_factory=dict)
    next_levels: dict[int, int] = field(default_factory=dict)
    written: BoardSettings = BoardSettings()
    at_boot: BoardSettings = BoardSettings()

    @property
    def is_reboot_needed(self) -> bool:
        return self.written != self.at_boot

    @property
    def one_wire_pin_at_boot(self) -> int | None:
        return self.at_boot.one_wire_pin or self.hand_set_one_wire_pin

    @property
    def is_i2c_on_at_boot(self) -> bool:
        return self.at_boot.is_i2c_on or self.hand_set_i2c


class Board:
    """This board, as the agent's own unprivileged user sees it."""

    def __init__(
        self,
        places: BoardPlaces | None = None,
        clock: Callable[[], float] = time.monotonic,
        find_chip_label: Callable[[], str | None] = find_header_chip_label,
        read_model: Callable[[], str | None] = board.read_board_model,
        read_host_boot_id: Callable[[], str | None] = read_boot_id,
    ) -> None:
        self._places = places or BoardPlaces()
        self._clock = clock
        self._header_chip = find_chip_label()
        self.model = read_model()
        self.host_boot_id = read_host_boot_id()
        self.probes: tuple[FoundProbe, ...] = ()
        # The configuration whose answer is awaited, and since when.
        self._awaited_write: tuple[str, float] | None = None

    def has_helper(self) -> bool:
        return os.access(self._places.folder.requests_folder, os.W_OK)

    def can_write_settings(self) -> bool:
        return self.has_helper() and self._places.boot_file.is_file()

    def list_header_pins(self) -> tuple[int, ...]:
        return board.list_header_pins(self.model)

    def read_reserved_pins(
        self, sensor_kind: str, chosen_buses: BusSettings | None = None
    ) -> dict[int, str]:
        reserved = board.read_reserved_pins(sensor_kind, chosen_buses, self._places.buses)
        one_wire_pin = self.read_running_one_wire_pin(self._read_boot_facts_or_none())
        # The file may already name another pin, for the next boot.
        return {**reserved, one_wire_pin: board.ONE_WIRE_REASON} if one_wire_pin else reserved

    def request(self, action: str, request_id: str) -> None:
        """Left for the root helper, whose path unit is watching for the file."""
        request_file = self._places.folder.request_file(action)
        partial_request = request_file.with_name(f"{request_file.name}{PARTIAL_REQUEST_SUFFIX}")
        partial_request.write_text(f"{request_id}\n")
        os.replace(partial_request, request_file)
        sync_directory(request_file.parent)

    def is_write_waiting(self) -> bool:
        return os.path.lexists(self._places.folder.request_file(RequestedAction.WRITE))

    def read_reboot_refusal(self, order_id: str) -> str | None:
        status = read_helper_status(self._places.folder, RequestedAction.REBOOT)
        if status is None or status.request_id != order_id or not status.is_problem:
            return None
        return status.reason or status.state

    def build_report(self, config: AgentConfig, takes_leader_settings: bool) -> dict:
        facts, boot_file_problem = self._read_boot_facts()
        takes_settings = takes_leader_settings and self.can_write_settings()
        is_writing, helper_problem = self._read_write_progress(config)
        problem = helper_problem or (boot_file_problem if takes_settings else None)
        report = {
            "model": self.model,
            "headerChip": self._header_chip,
            "headerPins": list(self.list_header_pins()),
            "takesSettings": takes_settings,
            "takesReboot": self.has_helper(),
            "hostBootId": self.host_boot_id,
            "isI2cOn": self._is_i2c_on(),
            "oneWirePin": self.read_running_one_wire_pin(facts),
            "isI2cSetByHand": facts.hand_set_i2c,
            "oneWirePinSetByHand": facts.hand_set_one_wire_pin,
            "bootLevels": describe_levels(facts.levels_at_boot),
            "nextBootLevels": describe_levels(facts.next_levels),
            "bootLevelPinsSetByHand": sorted(facts.hand_set_levels),
            "isRebootNeeded": facts.is_reboot_needed,
            "missingBuses": self._list_missing_buses(facts),
            "isWriting": is_writing,
            "probes": [probe.describe() for probe in self.probes],
        }
        return {**report, "problem": problem} if problem else report

    def read_running_one_wire_pin(self, facts: BootFacts | None) -> int | None:
        if not board.has_one_wire_master(self._places.buses.one_wire_devices):
            return None
        pin_at_boot = facts.one_wire_pin_at_boot if facts else None
        return pin_at_boot or board.DEFAULT_ONE_WIRE_PIN

    def find_probes(self, named_roms: set[str]) -> tuple[FoundProbe, ...]:
        """Every probe on the bus; the sensor already reads the named ones, so they are not read."""
        roms = sorted(
            device.name
            for device in self._places.one_wire_root.glob(DS18B20_FAMILY_GLOB)
            if ROM_PATTERN.match(device.name)
        )[:MAX_PROBES_READ]
        return tuple(
            FoundProbe(rom, None if rom in named_roms else self._read_temperature(rom))
            for rom in roms
        )

    def _read_temperature(self, rom: str) -> float | None:
        try:
            text = (self._places.one_wire_root / rom / SLAVE_FILE).read_text()
        except OSError:
            return None
        temperature = parse_w1_slave(text)
        return temperature.value if temperature.valid else None

    def _is_i2c_on(self) -> bool:
        return Path(self._places.buses.i2c_device).exists()

    def _list_missing_buses(self, facts: BootFacts) -> list[str]:
        missing = []
        if facts.is_i2c_on_at_boot and not self._is_i2c_on():
            missing.append(Bus.I2C)
        has_master = board.has_one_wire_master(self._places.buses.one_wire_devices)
        if facts.one_wire_pin_at_boot is not None and not has_master:
            missing.append(Bus.ONE_WIRE)
        return missing

    def _read_boot_facts_or_none(self) -> BootFacts:
        return self._read_boot_facts()[0]

    def _read_boot_facts(self) -> tuple[BootFacts, str | None]:
        try:
            boot_file = parse_boot_file(self._places.boot_file.read_bytes())
        except OSError:
            return BootFacts(), None
        except BoardSettingsRefused as problem:
            return BootFacts(), str(problem)
        facts = self._read_block_facts(boot_file)
        try:
            hand_set = read_hand_set_board(boot_file)
        except BoardSettingsRefused as problem:
            return facts, str(problem)
        return replace(
            facts,
            hand_set_i2c=hand_set.is_i2c_on,
            hand_set_one_wire_pin=hand_set.one_wire_pin,
            hand_set_levels=hand_set.boot_levels,
            levels_at_boot=hand_set.find_sure_levels(facts.at_boot.boot_levels),
            next_levels=hand_set.find_sure_levels(facts.written.boot_levels),
        ), None

    def _read_block_facts(self, boot_file: BootFile) -> BootFacts:
        block_at_boot = read_block_at_boot(self._places.folder, self.host_boot_id, boot_file.block)
        return BootFacts(
            written=read_block_settings(boot_file.block),
            at_boot=read_block_settings(block_at_boot),
        )

    def _read_write_progress(self, config: AgentConfig) -> tuple[bool, str | None]:
        """Whether the helper still has this configuration to write, and why it did not."""
        if config.bus_settings is None or config.config_id is None:
            return False, None
        status = read_helper_status(self._places.folder, RequestedAction.WRITE)
        if self._has_answered(status, config.config_id):
            return False, status.reason or status.state if status.is_problem else None
        if self._has_waited_too_long(config.config_id):
            return False, HELPER_NEVER_ANSWERED
        return True, None

    def _has_answered(self, status: HelperStatus | None, config_id: str) -> bool:
        return status is not None and status.request_id == config_id and not self.is_write_waiting()

    def _has_waited_too_long(self, config_id: str) -> bool:
        now = self._clock()
        if self._awaited_write is None or self._awaited_write[0] != config_id:
            self._awaited_write = (config_id, now)
        return now - self._awaited_write[1] >= HELPER_ANSWER_WAIT_S


def describe_levels(levels: dict[int, int]) -> list[dict]:
    return [{"pin": pin, "level": level} for pin, level in sorted(levels.items())]


def is_same_report(earlier: dict | None, later: dict | None) -> bool:
    """Whether the server already knows this, give or take the room warming or cooling."""
    if earlier is None or later is None:
        return earlier is later
    if {**earlier, "probes": None} != {**later, "probes": None}:
        return False
    return len(earlier["probes"]) == len(later["probes"]) and all(
        is_same_probe(earlier_probe, later_probe)
        for earlier_probe, later_probe in zip(earlier["probes"], later["probes"], strict=True)
    )


def is_same_probe(earlier: dict, later: dict) -> bool:
    if earlier["rom"] != later["rom"]:
        return False
    earlier_c, later_c = earlier["temperatureC"], later["temperatureC"]
    if earlier_c is None or later_c is None:
        return earlier_c is later_c
    return abs(earlier_c - later_c) < WARMED_BY_C


class ProbeFinder:
    """Looks for probes on its own thread: a read takes most of a second, and the main loop
    checks the dead-man."""

    def __init__(self, watched_board: Board, list_named_roms: Callable[[], set[str]]) -> None:
        self._board = watched_board
        self._list_named_roms = list_named_roms

    def look_once(self) -> None:
        self._board.probes = self._board.find_probes(self._list_named_roms())

    def start(self) -> None:
        threading.Thread(target=self._look_for_ever, name="probes", daemon=True).start()

    def _look_for_ever(self) -> None:
        while True:
            try:
                self.look_once()
            except Exception:  # noqa: BLE001 - a bus fault must not end the search
                log.exception("could not look for 1-wire probes")
            time.sleep(PROBE_READ_INTERVAL_S)
