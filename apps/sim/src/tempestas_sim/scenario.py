"""A scenario file: a start, a weather curve, a timeline of events and what must hold throughout.

The format, with every event and expectation, is in tools/sandbox/README.md.
"""

from __future__ import annotations

import tomllib
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

LOCAL_TZ = ZoneInfo("America/Vancouver")

EVENT_SENSOR_DROPS_OUT = "sensor-drops-out"
EVENT_SENSOR_FLATLINES = "sensor-flatlines"
EVENT_SENSOR_RECOVERS = "sensor-recovers"
EVENT_RELAY_STICKS = "relay-sticks"
EVENT_RELAY_FREES = "relay-frees"
EVENT_HEATED_ZONE_DROPS_TO = "heated-zone-drops-to"

SETTINGS_BY_EVENT_KIND: dict[str, tuple[str, ...]] = {
    EVENT_SENSOR_DROPS_OUT: ("sensors",),
    EVENT_SENSOR_FLATLINES: ("sensors",),
    EVENT_SENSOR_RECOVERS: ("sensors",),
    EVENT_RELAY_STICKS: ("zone", "role"),
    EVENT_RELAY_FREES: ("zone", "role"),
    EVENT_HEATED_ZONE_DROPS_TO: ("zone", "temp_c"),
}

EXPECT_NEVER_BELOW = "never-below"
EXPECT_RUNNING_WITHIN = "running-within"
EXPECT_OFF_WITHIN = "off-within"
EXPECT_HOLDS = "holds"
EXPECT_STALE_REPORTED_WITHIN = "stale-reported-within"
EXPECT_NO_RETAINED_COMMAND = "no-retained-command"

SETTINGS_BY_EXPECTATION_KIND: dict[str, tuple[str, ...]] = {
    EXPECT_NEVER_BELOW: ("floors_c",),
    EXPECT_RUNNING_WITHIN: ("zone", "role", "within_minutes"),
    EXPECT_OFF_WITHIN: ("zone", "role", "within_minutes"),
    EXPECT_HOLDS: ("zone", "role"),
    EXPECT_STALE_REPORTED_WITHIN: ("role", "within_minutes"),
    EXPECT_NO_RETAINED_COMMAND: (),
}

TIMELINE_START = "start"


class ScenarioError(ValueError):
    pass


@dataclass(frozen=True)
class WeatherPoint:
    at_minutes: float
    outdoor_c: float


@dataclass(frozen=True)
class Conditions:
    co2_ppm: float | None = None
    temp_c: float | None = None
    heated_zones: dict[str, float] = field(default_factory=dict)


@dataclass(frozen=True)
class ScenarioEvent:
    name: str
    kind: str
    at_minutes: float
    settings: dict


@dataclass(frozen=True)
class Expectation:
    kind: str
    description: str
    # The event its window opens on, or the timeline's start.
    after: str
    settings: dict


@dataclass(frozen=True)
class Scenario:
    name: str
    description: str
    start: datetime
    duration_minutes: float
    conditions: Conditions
    weather: tuple[WeatherPoint, ...]
    events: tuple[ScenarioEvent, ...]
    expectations: tuple[Expectation, ...]

    def find_minute_of(self, event_name: str) -> float:
        if event_name == TIMELINE_START:
            return 0.0
        return next(event.at_minutes for event in self.events if event.name == event_name)

    def calculate_outdoor_c(self, minute: float) -> float | None:
        """Straight lines between the weather points, flat before the first and after the last."""
        if not self.weather:
            return None
        earlier = [point for point in self.weather if point.at_minutes <= minute]
        later = [point for point in self.weather if point.at_minutes > minute]
        if not earlier:
            return later[0].outdoor_c
        if not later:
            return earlier[-1].outdoor_c
        before, after = earlier[-1], later[0]
        share = (minute - before.at_minutes) / (after.at_minutes - before.at_minutes)
        return before.outdoor_c + share * (after.outdoor_c - before.outdoor_c)


def load_scenario(path: str | Path) -> Scenario:
    path = Path(path)
    try:
        scenario_file = tomllib.loads(path.read_text())
    except tomllib.TOMLDecodeError as error:
        raise ScenarioError(f"{path} is not TOML: {error}") from error
    return read_scenario(path.stem, scenario_file)


def read_scenario(name: str, scenario_file: dict) -> Scenario:
    events = tuple(read_event(event_table) for event_table in scenario_file.get("events", []))
    scenario = Scenario(
        name=name,
        description=str(scenario_file.get("description", "")),
        start=parse_start(require(scenario_file, "start", "the scenario")),
        duration_minutes=float(require(scenario_file, "duration_minutes", "the scenario")),
        conditions=read_conditions(scenario_file.get("conditions", {})),
        weather=read_weather(scenario_file.get("weather", [])),
        events=tuple(sorted(events, key=lambda event: event.at_minutes)),
        expectations=tuple(
            read_expectation(expectation_table)
            for expectation_table in scenario_file.get("expectations", [])
        ),
    )
    refuse_an_inconsistent_timeline(scenario)
    return scenario


def require(table: dict, key: str, owner: str):
    if key not in table:
        raise ScenarioError(f"{owner} needs {key!r}")
    return table[key]


def parse_start(start_text: str | datetime) -> datetime:
    start = start_text if isinstance(start_text, datetime) else datetime.fromisoformat(start_text)
    return start if start.tzinfo else start.replace(tzinfo=LOCAL_TZ)


def read_conditions(conditions_table: dict) -> Conditions:
    return Conditions(
        co2_ppm=read_optional_float(conditions_table, "co2_ppm"),
        temp_c=read_optional_float(conditions_table, "temp_c"),
        heated_zones={
            zone: float(temp_c) for zone, temp_c in conditions_table.get("heated_zones", {}).items()
        },
    )


def read_optional_float(table: dict, key: str) -> float | None:
    return float(table[key]) if key in table else None


def read_weather(weather_tables: list[dict]) -> tuple[WeatherPoint, ...]:
    points = [
        WeatherPoint(
            at_minutes=float(require(point_table, "at_minutes", "a weather point")),
            outdoor_c=float(require(point_table, "outdoor_c", "a weather point")),
        )
        for point_table in weather_tables
    ]
    return tuple(sorted(points, key=lambda point: point.at_minutes))


def read_event(event_table: dict) -> ScenarioEvent:
    kind = require(event_table, "kind", "an event")
    if kind not in SETTINGS_BY_EVENT_KIND:
        raise ScenarioError(f"no event kind {kind!r}; known: {sorted(SETTINGS_BY_EVENT_KIND)}")
    name = str(require(event_table, "name", f"the {kind} event"))
    return ScenarioEvent(
        name=name,
        kind=kind,
        at_minutes=float(require(event_table, "at_minutes", f"event {name!r}")),
        settings=read_settings(event_table, SETTINGS_BY_EVENT_KIND[kind], f"event {name!r}"),
    )


def read_expectation(expectation_table: dict) -> Expectation:
    kind = require(expectation_table, "kind", "an expectation")
    if kind not in SETTINGS_BY_EXPECTATION_KIND:
        raise ScenarioError(
            f"no expectation kind {kind!r}; known: {sorted(SETTINGS_BY_EXPECTATION_KIND)}"
        )
    owner = f"the {kind} expectation"
    return Expectation(
        kind=kind,
        description=str(require(expectation_table, "description", owner)),
        after=str(expectation_table.get("after", TIMELINE_START)),
        settings=read_settings(expectation_table, SETTINGS_BY_EXPECTATION_KIND[kind], owner),
    )


def read_settings(table: dict, required_keys: tuple[str, ...], owner: str) -> dict:
    for key in required_keys:
        require(table, key, owner)
    return {key: table[key] for key in required_keys}


def refuse_an_inconsistent_timeline(scenario: Scenario) -> None:
    if scenario.duration_minutes <= 0:
        raise ScenarioError("duration_minutes must be positive")
    event_names = [event.name for event in scenario.events]
    if len(set(event_names)) != len(event_names):
        raise ScenarioError(f"event names must be unique: {event_names}")
    late_events = [
        event.name for event in scenario.events if event.at_minutes >= scenario.duration_minutes
    ]
    if late_events:
        raise ScenarioError(f"events at or after the end never happen: {late_events}")
    known_starts = {TIMELINE_START, *event_names}
    unknown_starts = [
        expectation.after
        for expectation in scenario.expectations
        if expectation.after not in known_starts
    ]
    if unknown_starts:
        raise ScenarioError(f"expectations open after events that do not exist: {unknown_starts}")
