"""Sensors a scenario has broken: one that says nothing, or one stuck repeating its last reading."""

from __future__ import annotations

from .world import PositionPlacement

FAULT_DROPS_OUT = "drops-out"
FAULT_FLATLINES = "flatlines"
SENSOR_FAULTS = (FAULT_DROPS_OUT, FAULT_FLATLINES)

ZONE_SELECTOR_PREFIX = "zone:"
NODE_SELECTOR_PREFIX = "node:"
GAP_READING = {"is_gap": True}


class SensorFaults:
    def __init__(self) -> None:
        self.faults_by_position: dict[str, str] = {}
        self._flatlined_readings: dict[str, dict] = {}

    def break_sensors(self, positions: list[str], fault: str) -> None:
        if fault not in SENSOR_FAULTS:
            raise ValueError(f"fault must be one of {SENSOR_FAULTS}, not {fault!r}")
        for position in positions:
            self.faults_by_position[position] = fault
            self._flatlined_readings.pop(position, None)

    def repair_sensors(self, positions: list[str]) -> None:
        for position in positions:
            self.faults_by_position.pop(position, None)
            self._flatlined_readings.pop(position, None)

    def apply(self, position: str, reading: dict) -> dict:
        fault = self.faults_by_position.get(position)
        if fault == FAULT_DROPS_OUT:
            return GAP_READING
        if fault == FAULT_FLATLINES:
            return self._flatlined_readings.setdefault(position, reading)
        return reading


def select_positions(selector: str, placements: dict[str, PositionPlacement]) -> list[str]:
    """`zone:<slug>`, `node:<slug>` or `<node>/<sensor>`, so a scenario names no world position."""
    selected = sorted(
        position for position, placement in placements.items() if is_selected(selector, placement)
    )
    if not selected:
        raise ValueError(f"no sensor in the world matches {selector!r}")
    return selected


def is_selected(selector: str, placement: PositionPlacement) -> bool:
    if selector.startswith(ZONE_SELECTOR_PREFIX):
        return placement.zone == selector.removeprefix(ZONE_SELECTOR_PREFIX)
    if placement.sensor is None:
        return False
    if selector.startswith(NODE_SELECTOR_PREFIX):
        node_id = selector.removeprefix(NODE_SELECTOR_PREFIX)
        return placement.sensor.split("/", 1)[0] == node_id
    return placement.sensor == selector
