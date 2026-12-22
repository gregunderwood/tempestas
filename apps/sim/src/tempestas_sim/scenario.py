"""A scenario file: a start, a weather curve, a timeline of events and what must hold throughout.

The format, with every event and expectation, is in tools/sandbox/README.md.
"""

from __future__ import annotations

import math
import re
import tomllib
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

LOCAL_TZ = ZoneInfo("America/Vancouver")


def read_local_offset(sim_time: str) -> timedelta | None:
    return datetime.fromisoformat(sim_time).astimezone(LOCAL_TZ).utcoffset()


EVENT_SENSOR_DROPS_OUT = "sensor-drops-out"
EVENT_SENSOR_FLATLINES = "sensor-flatlines"
EVENT_SENSOR_RECOVERS = "sensor-recovers"
EVENT_RELAY_STICKS = "relay-sticks"
EVENT_RELAY_FREES = "relay-frees"
EVENT_LOAD_FAILS = "load-fails"
EVENT_LOAD_RECOVERS = "load-recovers"
EVENT_HEATED_ZONE_DROPS_TO = "heated-zone-drops-to"
EVENT_NODE_GOES_OFFLINE = "node-goes-offline"
EVENT_NODE_RETURNS = "node-returns"
EVENT_BROKER_RESTARTS = "broker-restarts"

HOW_CLEAN = "clean"
HOW_LAST_WILL = "last-will"
OFFLINE_HOWS = (HOW_CLEAN, HOW_LAST_WILL)

SETTINGS_BY_EVENT_KIND: dict[str, tuple[str, ...]] = {
    EVENT_SENSOR_DROPS_OUT: ("sensors",),
    EVENT_SENSOR_FLATLINES: ("sensors",),
    EVENT_SENSOR_RECOVERS: ("sensors",),
    EVENT_RELAY_STICKS: ("zone", "role"),
    EVENT_RELAY_FREES: ("zone", "role"),
    EVENT_LOAD_FAILS: ("zone", "role"),
    EVENT_LOAD_RECOVERS: ("zone", "role"),
    EVENT_HEATED_ZONE_DROPS_TO: ("zone", "temp_c"),
    EVENT_NODE_GOES_OFFLINE: ("node", "how"),
    EVENT_NODE_RETURNS: ("node",),
    EVENT_BROKER_RESTARTS: (),
}
NODE_EVENT_KINDS = (EVENT_NODE_GOES_OFFLINE, EVENT_NODE_RETURNS)
# These act on the environment's own processes, not on the world.
PROCESS_EVENT_KINDS = (*NODE_EVENT_KINDS, EVENT_BROKER_RESTARTS)

EXPECT_NEVER_BELOW = "never-below"
EXPECT_RUNNING_WITHIN = "running-within"
EXPECT_OFF_WITHIN = "off-within"
EXPECT_HOLDS = "holds"
EXPECT_STALE_REPORTED_WITHIN = "stale-reported-within"
EXPECT_NO_RETAINED_COMMAND = "no-retained-command"
EXPECT_NODE_OFFLINE_WITHIN = "node-offline-within"
EXPECT_PINS_UNKNOWN_WITHIN = "pins-unknown-within"
EXPECT_PINS_KNOWN_WITHIN = "pins-known-within"
EXPECT_EVERY_NODE_RECONNECTS_WITHIN = "every-node-reconnects-within"
EXPECT_NO_RELAY_CHANGES = "no-relay-changes"
EXPECT_RULES_EVALUATED_ONCE_PER_STEP = "rules-evaluated-once-per-step"
EXPECT_RULES_FOLLOW_LOCAL_TIME = "rules-follow-local-time"
EXPECT_PROBLEM_REPORTED_WITHIN = "problem-reported-within"

SETTINGS_BY_EXPECTATION_KIND: dict[str, tuple[str, ...]] = {
    EXPECT_NEVER_BELOW: ("floors_c",),
    EXPECT_RUNNING_WITHIN: ("zone", "role", "within_minutes"),
    EXPECT_OFF_WITHIN: ("zone", "role", "within_minutes"),
    EXPECT_HOLDS: ("zone", "role"),
    EXPECT_STALE_REPORTED_WITHIN: ("role", "within_minutes"),
    EXPECT_NO_RETAINED_COMMAND: (),
    EXPECT_NODE_OFFLINE_WITHIN: ("node", "within_minutes"),
    EXPECT_PINS_UNKNOWN_WITHIN: ("node", "within_minutes"),
    EXPECT_PINS_KNOWN_WITHIN: ("node", "within_minutes"),
    EXPECT_EVERY_NODE_RECONNECTS_WITHIN: ("within_minutes",),
    EXPECT_NO_RELAY_CHANGES: ("for_minutes",),
    EXPECT_RULES_EVALUATED_ONCE_PER_STEP: ("step_seconds",),
    EXPECT_RULES_FOLLOW_LOCAL_TIME: (),
    EXPECT_PROBLEM_REPORTED_WITHIN: ("mentions", "within_minutes"),
}

# A node's slug, or "<zone>/<role>" for whichever node wires that role, so one file fits many sites.
NODE_SLUG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*$")
NODE_BY_ROLE_PATTERN = re.compile(r"^(?P<zone>[a-z0-9-]+)/(?P<role>[a-z0-9_]+)$")

TIMELINE_START = "start"
# Opens a window at the first look in a new UTC offset, a minute no file can know beforehand.
CLOCKS_CHANGE = "clocks-change"
OPENS_WHEN_SEEN = math.inf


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

    @property
    def is_process_event(self) -> bool:
        return self.kind in PROCESS_EVENT_KINDS


@dataclass(frozen=True)
class Expectation:
    kind: str
    description: str
    # The event its window opens on, the timeline's start, or the clocks' change.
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
        if event_name == CLOCKS_CHANGE:
            return OPENS_WHEN_SEEN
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
    owner = f"event {name!r}"
    settings = read_settings(event_table, SETTINGS_BY_EVENT_KIND[kind], owner)
    if "node" in settings:
        refuse_an_unreadable_node(settings["node"], owner)
    if kind == EVENT_NODE_GOES_OFFLINE and settings["how"] not in OFFLINE_HOWS:
        raise ScenarioError(
            f"{owner} goes offline {settings['how']!r}; how is one of {list(OFFLINE_HOWS)}"
        )
    return ScenarioEvent(
        name=name,
        kind=kind,
        at_minutes=float(require(event_table, "at_minutes", owner)),
        settings=settings,
    )


def refuse_an_unreadable_node(node: object, owner: str) -> None:
    if not is_readable_node(node):
        raise ScenarioError(f"{owner} names node {node!r}: use a node's slug or <zone>/<role>")


def is_readable_node(node: object) -> bool:
    return isinstance(node, str) and bool(
        NODE_SLUG_PATTERN.match(node) or NODE_BY_ROLE_PATTERN.match(node)
    )


def read_expectation(expectation_table: dict) -> Expectation:
    kind = require(expectation_table, "kind", "an expectation")
    if kind not in SETTINGS_BY_EXPECTATION_KIND:
        raise ScenarioError(
            f"no expectation kind {kind!r}; known: {sorted(SETTINGS_BY_EXPECTATION_KIND)}"
        )
    owner = f"the {kind} expectation"
    settings = read_settings(expectation_table, SETTINGS_BY_EXPECTATION_KIND[kind], owner)
    if "node" in settings:
        refuse_an_unreadable_node(settings["node"], owner)
    return Expectation(
        kind=kind,
        description=str(require(expectation_table, "description", owner)),
        after=str(expectation_table.get("after", TIMELINE_START)),
        settings=settings,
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
    known_starts = {TIMELINE_START, CLOCKS_CHANGE, *event_names}
    unknown_starts = [
        expectation.after
        for expectation in scenario.expectations
        if expectation.after not in known_starts
    ]
    if unknown_starts:
        raise ScenarioError(f"expectations open after events that do not exist: {unknown_starts}")


def refuse_a_return_without_a_departure(events: tuple[ScenarioEvent, ...]) -> None:
    offline_nodes: set[str] = set()
    for event in events:
        node = event.settings.get("node")
        if event.kind == EVENT_NODE_GOES_OFFLINE:
            if node in offline_nodes:
                raise ScenarioError(f"event {event.name!r} takes {node} offline while it is")
            offline_nodes.add(node)
        if event.kind == EVENT_NODE_RETURNS:
            if node not in offline_nodes:
                raise ScenarioError(
                    f"event {event.name!r} brings back {node}, which no earlier event took offline"
                )
            offline_nodes.discard(node)


def list_named_nodes(scenario: Scenario) -> set[str]:
    return {
        str(table.settings["node"])
        for table in (*scenario.events, *scenario.expectations)
        if "node" in table.settings
    }


def name_nodes_by_slug(scenario: Scenario, slugs_by_selector: dict[str, str]) -> Scenario:
    """The same scenario with every `<zone>/<role>` it names swapped for that node's slug.

    Departures and returns are matched here, so a node named both ways is one node.
    """

    def swap(settings: dict) -> dict:
        if "node" not in settings:
            return settings
        return {**settings, "node": slugs_by_selector[settings["node"]]}

    named_by_slug = replace(
        scenario,
        events=tuple(replace(event, settings=swap(event.settings)) for event in scenario.events),
        expectations=tuple(
            replace(expectation, settings=swap(expectation.settings))
            for expectation in scenario.expectations
        ),
    )
    refuse_a_return_without_a_departure(named_by_slug.events)
    return named_by_slug
