"""A virtual environment of a real site, worked out from its snapshot: tools/sandbox/README.md."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field, replace

from .heated_zones import HEAT_SOURCE_ROLES, ROLE_HEAT_TAPE, ROLE_HEATER, HeatedZone, Probe
from .site_snapshot import LatestReading, SiteSnapshot
from .world import (
    CONTACT_NORMALLY_CLOSED,
    CONTACT_NORMALLY_OPEN,
    GREENHOUSE_ZONE,
    ROLE_CO2,
    ROLE_FAN,
    ROLE_HPS,
    ROLE_NONE,
    Air,
    Fixture,
    Model,
    Site,
    saturation_pressure,
)

DISABLED_STATUS = "disabled"
ACTIVE_LOW_ON_LEVEL = 0
MILLISECONDS_PER_SECOND = 1000.0
MIN_SAMPLE_INTERVAL_S = 5.0
DEFAULT_SAMPLE_INTERVAL_S = 10.0
PERCENT = 100.0

# Lights are all modelled as HPS: a snapshot does not say which lamp a relay drives.
WORLD_ROLE_BY_DEVICE_ROLE = {
    "co2_generator": ROLE_CO2,
    "exhaust_fan": ROLE_FAN,
    "lights": ROLE_HPS,
    "heater": ROLE_HEATER,
    "heat_tape": ROLE_HEAT_TAPE,
}
GREENHOUSE_WORLD_ROLES = (ROLE_CO2, ROLE_FAN, ROLE_HPS)
# docs/Hardware.md: heaters and heat tape hang off NC contacts, so a released relay heats.
FAIL_ON_DEVICE_ROLES = ("heater", "heat_tape")


@dataclass(frozen=True)
class SensorPlacement:
    node_id: str
    sensor_id: str
    kind: str
    metrics: tuple[str, ...]
    position: str
    zone: str


@dataclass(frozen=True)
class AgentPlan:
    node_id: str
    kind: str
    pins: tuple[int, ...]
    failsafe: dict[int, int]
    sensors: tuple[SensorPlacement, ...]
    sample_interval_s: float


@dataclass
class EnvironmentPlan:
    """Everything a virtual environment of the site needs beyond its database."""

    fixtures: list[Fixture] = field(default_factory=list)
    agents: list[AgentPlan] = field(default_factory=list)
    added_sites: dict[str, Site] = field(default_factory=dict)
    added_probes: dict[str, Probe] = field(default_factory=dict)
    air: Air | None = None
    heated_zone_temps_c: dict[str, float] = field(default_factory=dict)
    # Keyed as the readings table keys a sensor: the node's database id and the sensor's id.
    positions_by_recorded_sensor: dict[tuple[str, str], str] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    def extend_model(self, model: Model) -> Model:
        return replace(model, sites={**model.sites, **self.added_sites})

    def extend_heated_zones(self, heated_zones: dict[str, HeatedZone]) -> dict[str, HeatedZone]:
        return {
            name: replace(zone, probes={**zone.probes, **self.list_added_probes_in(name)})
            for name, zone in heated_zones.items()
        }

    def list_added_probes_in(self, zone: str) -> dict[str, Probe]:
        return {
            position: probe for position, probe in self.added_probes.items() if probe.zone == zone
        }


def plan_environment(
    snapshot: SiteSnapshot, model: Model, heated_zones: dict[str, HeatedZone]
) -> EnvironmentPlan:
    planner = EnvironmentPlanner(snapshot, model, heated_zones)
    for node in list_simulated_nodes(snapshot):
        planner.plan_node(node)
    planner.plan_starting_air()
    planner.plan_starting_heated_zones()
    return planner.plan


def list_simulated_nodes(snapshot: SiteSnapshot) -> list[dict]:
    return [node for node in snapshot.nodes if node["status"] != DISABLED_STATUS]


def describe_sensor(node_id: str, sensor_id: str) -> str:
    return f"{node_id}/{sensor_id}"


def is_fail_on_role(device_role: str | None) -> bool:
    return device_role in FAIL_ON_DEVICE_ROLES


def calculate_failsafe_level(on_level: int, device_role: str | None) -> int:
    """The level that releases the relay: on an NC load that is its on level, so it fails on."""
    return on_level if is_fail_on_role(device_role) else 1 - on_level


class EnvironmentPlanner:
    def __init__(
        self, snapshot: SiteSnapshot, model: Model, heated_zones: dict[str, HeatedZone]
    ) -> None:
        self.snapshot = snapshot
        self.model = model
        self.heated_zones = heated_zones
        self.plan = EnvironmentPlan()
        self.placements: list[tuple[SensorPlacement, str]] = []

    def plan_node(self, node: dict) -> None:
        capabilities = node["capabilities"]
        zone = self.snapshot.find_zone_slug(node.get("zone_id"))
        sensors = tuple(
            self.place_sensor(node, sensor_capability, zone)
            for sensor_capability in capabilities.get("sensors", [])
        )
        pins = tuple(capabilities.get("gpio", {}).get("pins", []))
        failsafe = {pin: self.wire_pin(node, pin) for pin in pins}
        self.plan.agents.append(
            AgentPlan(
                node_id=node["slug"],
                kind=node["kind"],
                pins=pins,
                failsafe=failsafe,
                sensors=sensors,
                sample_interval_s=choose_sample_interval_s(capabilities.get("sensors", [])),
            )
        )

    def place_sensor(
        self, node: dict, sensor_capability: dict, zone: str | None
    ) -> SensorPlacement:
        node_id = node["slug"]
        sensor_id = sensor_capability["sensorId"]
        world_zone = self.choose_sensor_zone(node_id, sensor_id, zone)
        placement = SensorPlacement(
            node_id=node_id,
            sensor_id=sensor_id,
            kind=sensor_capability.get("kind", "world"),
            metrics=tuple(sensor_capability.get("metrics", [])),
            position=self.find_or_add_position(node_id, sensor_id, world_zone),
            zone=world_zone,
        )
        self.placements.append((placement, node["id"]))
        self.plan.positions_by_recorded_sensor[(node["id"], sensor_id)] = placement.position
        return placement

    def choose_sensor_zone(self, node_id: str, sensor_id: str, zone: str | None) -> str:
        if zone == GREENHOUSE_ZONE or zone in self.heated_zones:
            return zone
        self.plan.warnings.append(
            f"{describe_sensor(node_id, sensor_id)} is in zone {zone!r}, which the world does not "
            "model: it reads the greenhouse air"
        )
        return GREENHOUSE_ZONE

    def find_or_add_position(self, node_id: str, sensor_id: str, zone: str) -> str:
        sensor = describe_sensor(node_id, sensor_id)
        known_positions = self.list_known_positions(zone)
        measured = next(
            (position for position, entry in known_positions.items() if entry.sensor == sensor),
            None,
        )
        if measured is not None:
            return measured
        position = f"{node_id}-{sensor_id}"
        if zone == GREENHOUSE_ZONE:
            self.plan.added_sites[position] = Site(position, 0.0, 0.0, sensor=sensor)
        else:
            self.plan.added_probes[position] = Probe(position, zone, 0.0, sensor=sensor)
        return position

    def list_known_positions(self, zone: str) -> dict[str, Site | Probe]:
        if zone == GREENHOUSE_ZONE:
            return dict(self.model.sites)
        return dict(self.heated_zones[zone].probes)

    def wire_pin(self, node: dict, pin: int) -> int:
        device = self.find_device(node["id"], pin)
        if device is None:
            self.add_fixture(node["slug"], pin, ROLE_NONE, ACTIVE_LOW_ON_LEVEL, GREENHOUSE_ZONE)
            return calculate_failsafe_level(ACTIVE_LOW_ON_LEVEL, None)
        on_level = int(device["on_level"])
        role, zone = self.choose_world_role(device)
        contact = CONTACT_NORMALLY_CLOSED if is_fail_on_role(device["role"]) else None
        self.add_fixture(node["slug"], pin, role, on_level, zone, contact)
        return calculate_failsafe_level(on_level, device["role"])

    def find_device(self, node_database_id: str, pin: int) -> dict | None:
        return next(
            (
                device
                for device in self.snapshot.devices
                if device["node_id"] == node_database_id and int(device["gpio"]) == pin
            ),
            None,
        )

    def choose_world_role(self, device: dict) -> tuple[str, str]:
        role = WORLD_ROLE_BY_DEVICE_ROLE.get(device["role"], ROLE_NONE)
        zone = self.snapshot.find_zone_slug(device["zone_id"])
        if role == ROLE_NONE or self.is_modelled(role, zone):
            return role, zone if self.is_known_zone(zone) else GREENHOUSE_ZONE
        self.plan.warnings.append(
            f"{device['name']} ({device['role']}) is in zone {zone!r}, where the world does not "
            "model it: its relay switches nothing"
        )
        return ROLE_NONE, GREENHOUSE_ZONE

    def is_known_zone(self, zone: str | None) -> bool:
        return zone == GREENHOUSE_ZONE or zone in self.heated_zones

    def is_modelled(self, role: str, zone: str | None) -> bool:
        if zone == GREENHOUSE_ZONE:
            return role in GREENHOUSE_WORLD_ROLES
        heated_zone = self.heated_zones.get(zone)
        return (
            heated_zone is not None
            and role in HEAT_SOURCE_ROLES
            and role in heated_zone.heat_source_deg_c_per_minute
        )

    def add_fixture(
        self,
        node_id: str,
        pin: int,
        role: str,
        on_level: int,
        zone: str,
        contact: str | None = None,
    ) -> None:
        self.plan.fixtures.append(
            Fixture(
                node_id=node_id,
                pin=pin,
                role=role,
                on_level=on_level,
                zone=zone,
                contact=contact or CONTACT_NORMALLY_OPEN,
            )
        )

    def plan_starting_air(self) -> None:
        newest = self.find_newest_reading(GREENHOUSE_ZONE, is_whole_air_reading)
        if newest is None:
            return
        placement, reading = newest
        site = self.find_site(placement.position)
        temp_c = reading.temperature_c - site.temp_offset_c
        sensor_humidity_hpa = (
            reading.humidity_pct / PERCENT * saturation_pressure(reading.temperature_c)
        )
        self.plan.air = Air(
            co2_ppm=self.remove_co2_gradient(reading.co2_ppm, site),
            temp_c=temp_c,
            vapour_hpa=sensor_humidity_hpa,
        )

    def find_site(self, position: str) -> Site:
        return self.plan.added_sites.get(position) or self.model.sites[position]

    def remove_co2_gradient(self, co2_ppm: float, site: Site) -> float:
        outdoor_ppm = self.model.outdoor_co2_ppm
        enrichment = max(0.0, co2_ppm - outdoor_ppm)
        return outdoor_ppm + enrichment / (1.0 + site.co2_gradient_fraction)

    def plan_starting_heated_zones(self) -> None:
        for zone in self.heated_zones:
            newest = self.find_newest_reading(zone, has_temperature)
            if newest is None:
                continue
            placement, reading = newest
            probe = self.plan.added_probes.get(placement.position) or self.heated_zones[
                zone
            ].probes.get(placement.position)
            offset_c = probe.temp_offset_c if probe else 0.0
            self.plan.heated_zone_temps_c[zone] = reading.temperature_c - offset_c

    def find_newest_reading(
        self, zone: str, is_usable: Callable[[LatestReading], bool]
    ) -> tuple[SensorPlacement, LatestReading] | None:
        candidates = [
            (placement, reading)
            for placement, node_database_id in self.placements
            if placement.zone == zone
            and (
                reading := self.snapshot.latest_readings.get(
                    (node_database_id, placement.sensor_id)
                )
            )
            and is_usable(reading)
        ]
        return max(candidates, key=lambda candidate: candidate[1].created_at, default=None)


def has_temperature(reading: LatestReading) -> bool:
    return reading.temperature_c is not None


def is_whole_air_reading(reading: LatestReading) -> bool:
    return (
        reading.temperature_c is not None
        and reading.humidity_pct is not None
        and reading.co2_ppm is not None
    )


def choose_sample_interval_s(sensor_capabilities: list[dict]) -> float:
    intervals_ms = [
        sensor_capability["sampleIntervalMs"]
        for sensor_capability in sensor_capabilities
        if sensor_capability.get("sampleIntervalMs")
    ]
    if not intervals_ms:
        return DEFAULT_SAMPLE_INTERVAL_S
    return max(MIN_SAMPLE_INTERVAL_S, min(intervals_ms) / MILLISECONDS_PER_SECOND)
