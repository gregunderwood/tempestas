"""The site as one pure object that every agent acts on; see tools/sandbox/README.md."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from .heated_zones import HEAT_SOURCE_ROLES, HeatedZone, Probe, ProbeReading
from .measured import is_comment_key, read_measured_value

ROLE_CO2 = "co2_generator"
ROLE_FAN = "exhaust_fan"
ROLE_HPS = "hps_lights"
ROLE_MH = "mh_light"
ROLE_NONE = "none"

GREENHOUSE_ZONE = "greenhouse"

CONTACT_NORMALLY_OPEN = "NO"
CONTACT_NORMALLY_CLOSED = "NC"
CONTACTS = (CONTACT_NORMALLY_OPEN, CONTACT_NORMALLY_CLOSED)

VALID_LEVELS = (0, 1)

MAGNUS_COEFFICIENT_HPA = 6.112
MAGNUS_TEMPERATURE_FACTOR = 17.62
MAGNUS_TEMPERATURE_OFFSET_C = 243.12

MINUTES_PER_DAY = 1440.0
COLDEST_MINUTE_OF_DAY = 300.0

SUBSTEP_MINUTES = 0.5
NEGLIGIBLE_MINUTES = 1e-9

TRANSPIRATION_HPA_PER_MINUTE = 0.02
FAN_VAPOUR_TARGET_HPA = 8.0
FAN_VAPOUR_CLEAR_FRACTION_PER_MINUTE = 0.15
MINIMUM_VAPOUR_HPA = 1.0

DEFAULT_START_ENRICHMENT_PPM = 100
DEFAULT_START_TEMP_C = 15.0
DEFAULT_START_VAPOUR_HPA = 12.0
DEFAULT_HEATED_ZONE_START_C = 8.0


def saturation_pressure(temp_c: float) -> float:
    """Saturation vapour pressure in hPa, by the Magnus form the docs use."""
    return MAGNUS_COEFFICIENT_HPA * math.exp(
        (MAGNUS_TEMPERATURE_FACTOR * temp_c) / (MAGNUS_TEMPERATURE_OFFSET_C + temp_c)
    )


@dataclass(frozen=True)
class Fixture:
    node_id: str
    pin: int
    role: str
    on_level: int
    zone: str = GREENHOUSE_ZONE
    # Which relay contact the load hangs off decides what it does while nobody drives the line.
    contact: str = CONTACT_NORMALLY_OPEN

    def __post_init__(self) -> None:
        if self.contact not in CONTACTS:
            raise ValueError(f"contact must be one of {CONTACTS}, not {self.contact!r}")

    @property
    def key(self) -> tuple[str, int]:
        return (self.node_id, self.pin)

    @property
    def is_running_at_rest(self) -> bool:
        return self.contact == CONTACT_NORMALLY_CLOSED

    def is_running(self, level: int | None) -> bool:
        if level is None:
            return self.is_running_at_rest
        return level == self.on_level


@dataclass(frozen=True)
class Site:
    position: str
    co2_gradient_fraction: float
    temp_offset_c: float
    # The real sensor this site was measured on, as `<node>/<sensor>`, so a snapshot finds it.
    sensor: str | None = None


@dataclass
class Air:
    co2_ppm: float
    temp_c: float
    # Vapour pressure rather than RH, so sites at different temperatures report different RH.
    vapour_hpa: float


@dataclass
class Model:
    outdoor_co2_ppm: float
    leak_fraction_per_minute: float
    thermal_coupling_per_minute: float
    burner_co2_ppm_per_minute: float
    burner_transport_lag_minutes: float
    burner_deg_c_per_minute: float
    fan_clear_fraction_per_minute: float
    fan_temp_pull_per_minute: float
    hps_deg_c_per_minute: float
    mh_deg_c_per_minute: float
    sites: dict[str, Site] = field(default_factory=dict)

    @staticmethod
    def load(path: str | Path) -> Model:
        model_file = json.loads(Path(path).read_text())
        sites = {
            name: Site(
                position=name,
                co2_gradient_fraction=read_measured_value(site_section, "co2_gradient_fraction"),
                temp_offset_c=read_measured_value(site_section, "temp_offset_c"),
                sensor=site_section.get("sensor"),
            )
            for name, site_section in model_file["sites"].items()
            if not is_comment_key(name)
        }
        return Model(
            outdoor_co2_ppm=read_measured_value(model_file, "air", "outdoor_co2_ppm"),
            leak_fraction_per_minute=read_measured_value(
                model_file, "air", "leak_fraction_per_minute"
            ),
            thermal_coupling_per_minute=read_measured_value(
                model_file, "air", "thermal_coupling_per_minute"
            ),
            burner_co2_ppm_per_minute=read_measured_value(
                model_file, "burner", "co2_ppm_per_minute"
            ),
            burner_transport_lag_minutes=read_measured_value(
                model_file, "burner", "transport_lag_minutes"
            ),
            burner_deg_c_per_minute=read_measured_value(model_file, "burner", "deg_c_per_minute"),
            fan_clear_fraction_per_minute=read_measured_value(
                model_file, "fan", "clear_fraction_per_minute"
            ),
            fan_temp_pull_per_minute=read_measured_value(model_file, "fan", "temp_pull_per_minute"),
            hps_deg_c_per_minute=read_measured_value(model_file, "lights", "hps_deg_c_per_minute"),
            mh_deg_c_per_minute=read_measured_value(model_file, "lights", "mh_deg_c_per_minute"),
            sites=sites,
        )


@dataclass(frozen=True)
class PositionPlacement:
    zone: str
    # As `<node>/<sensor>`, or None for a modelled place no real sensor stands at.
    sensor: str | None


@dataclass(frozen=True)
class SiteReading:
    co2_ppm: float
    temperature_c: float
    humidity_pct: float


class World:
    def __init__(
        self,
        model: Model,
        fixtures: list[Fixture],
        *,
        air: Air | None = None,
        outdoor_mean_c: float = 12.0,
        outdoor_swing_c: float = 7.0,
        heated_zones: dict[str, HeatedZone] | None = None,
        heated_zone_start_c: float = DEFAULT_HEATED_ZONE_START_C,
    ) -> None:
        self.model = model
        self.heated_zones = heated_zones or {}
        reject_fixtures_outside_known_zones(fixtures, self.heated_zones)
        self.fixtures = {fixture.key: fixture for fixture in fixtures}
        self.heated_zone_temps_c = {name: heated_zone_start_c for name in self.heated_zones}
        self.probes = {
            position: probe
            for zone in self.heated_zones.values()
            for position, probe in zone.probes.items()
        }
        self.air = air or Air(
            co2_ppm=model.outdoor_co2_ppm + DEFAULT_START_ENRICHMENT_PPM,
            temp_c=DEFAULT_START_TEMP_C,
            vapour_hpa=DEFAULT_START_VAPOUR_HPA,
        )
        self.outdoor_mean_c = outdoor_mean_c
        self.outdoor_swing_c = outdoor_swing_c
        # Unknown, not off, until written: the rule the real backends follow.
        self.levels: dict[tuple[str, int], int | None] = {fixture.key: None for fixture in fixtures}
        # CO2 produced but not yet mixed to the sensor, which is what makes the burner overshoot.
        self.in_flight_ppm = 0.0
        # A scenario's weather, in place of the daily curve, until it is cleared.
        self.outdoor_override_c: float | None = None
        # A stuck contact keeps doing what it did, whatever its line is driven to.
        self.stuck_running: dict[tuple[str, int], bool] = {}
        # A failed load runs on its contact yet does nothing, as a burner that will not light.
        self.failed_loads: set[tuple[str, int]] = set()

    def set_level(self, node_id: str, pin: int, level: int) -> None:
        key = (node_id, pin)
        if key not in self.levels:
            raise KeyError(f"no fixture wired at {node_id}:{pin}")
        if level not in VALID_LEVELS:
            raise ValueError(f"level must be 0 or 1, not {level!r}")
        self.levels[key] = level

    def is_role_running(self, role: str, zone: str = GREENHOUSE_ZONE) -> bool:
        return any(
            self.is_line_running(key)
            for key, fixture in self.fixtures.items()
            if fixture.role == role and fixture.zone == zone
        )

    def is_role_working(self, role: str, zone: str = GREENHOUSE_ZONE) -> bool:
        return any(
            self.is_line_working(key)
            for key, fixture in self.fixtures.items()
            if fixture.role == role and fixture.zone == zone
        )

    def is_line_working(self, key: tuple[str, int]) -> bool:
        return self.is_line_running(key) and key not in self.failed_loads

    def is_line_running(self, key: tuple[str, int]) -> bool:
        if key in self.stuck_running:
            return self.stuck_running[key]
        return self.fixtures[key].is_running(self.levels.get(key))

    def list_lines(self, zone: str, role: str) -> list[tuple[str, int]]:
        return sorted(
            key
            for key, fixture in self.fixtures.items()
            if fixture.zone == zone and fixture.role == role
        )

    def stick_lines(self, zone: str, role: str) -> list[tuple[str, int]]:
        lines = self.list_lines(zone, role)
        if not lines:
            raise ValueError(f"no {role} line wired in zone {zone!r}")
        for key in lines:
            self.stuck_running[key] = self.is_line_running(key)
        return lines

    def free_lines(self, zone: str, role: str) -> list[tuple[str, int]]:
        lines = self.list_lines(zone, role)
        for key in lines:
            self.stuck_running.pop(key, None)
        return lines

    def fail_loads(self, zone: str, role: str) -> list[tuple[str, int]]:
        lines = self.list_lines(zone, role)
        if not lines:
            raise ValueError(f"no {role} line wired in zone {zone!r}")
        self.failed_loads.update(lines)
        return lines

    def restore_loads(self, zone: str, role: str) -> list[tuple[str, int]]:
        lines = self.list_lines(zone, role)
        self.failed_loads.difference_update(lines)
        return lines

    def set_outdoor_temp(self, outdoor_c: float | None) -> None:
        self.outdoor_override_c = outdoor_c

    def set_conditions(
        self,
        *,
        co2_ppm: float | None = None,
        temp_c: float | None = None,
        heated_zone_temps_c: dict[str, float] | None = None,
    ) -> None:
        unknown_zones = set(heated_zone_temps_c or {}) - set(self.heated_zones)
        if unknown_zones:
            raise ValueError(f"the world models no heated zone {sorted(unknown_zones)}")
        if co2_ppm is not None:
            self.air.co2_ppm = max(self.model.outdoor_co2_ppm, co2_ppm)
            self.in_flight_ppm = 0.0
        if temp_c is not None:
            self.air.temp_c = temp_c
            self.air.vapour_hpa = min(self.air.vapour_hpa, saturation_pressure(temp_c))
        self.heated_zone_temps_c.update(heated_zone_temps_c or {})

    def list_working_roles(self, zone: str) -> set[str]:
        return {
            fixture.role
            for key, fixture in self.fixtures.items()
            if fixture.zone == zone and self.is_line_working(key)
        }

    def calculate_outdoor_temp_c(self, minute_of_day: float) -> float:
        if self.outdoor_override_c is not None:
            return self.outdoor_override_c
        phase = ((minute_of_day - COLDEST_MINUTE_OF_DAY) / MINUTES_PER_DAY) * 2.0 * math.pi
        return self.outdoor_mean_c + self.outdoor_swing_c * math.sin(phase)

    def step(self, minutes: float, minute_of_day: float) -> None:
        """Advance the world in sub-steps, so a long jump stays stable."""
        remaining = minutes
        while remaining > NEGLIGIBLE_MINUTES:
            step_minutes = min(remaining, SUBSTEP_MINUTES)
            self._step_once(step_minutes, minute_of_day)
            remaining -= step_minutes

    def _step_once(self, step_minutes: float, minute_of_day: float) -> None:
        outdoor_c = self.calculate_outdoor_temp_c(minute_of_day)
        is_burner_on = self.is_role_working(ROLE_CO2)
        is_fan_on = self.is_role_working(ROLE_FAN)

        self._step_co2(step_minutes, is_burner_on, is_fan_on)
        self._step_temperature(step_minutes, outdoor_c, is_burner_on, is_fan_on)
        self._step_moisture(step_minutes, is_fan_on)
        self._step_heated_zones(step_minutes, outdoor_c)

    def _step_co2(self, step_minutes: float, is_burner_on: bool, is_fan_on: bool) -> None:
        model = self.model
        if is_burner_on:
            self.in_flight_ppm += model.burner_co2_ppm_per_minute * step_minutes
        drained = self.in_flight_ppm * (
            1.0 - math.exp(-step_minutes / model.burner_transport_lag_minutes)
        )
        self.in_flight_ppm -= drained

        enrichment = self.air.co2_ppm - model.outdoor_co2_ppm
        self.air.co2_ppm -= enrichment * model.leak_fraction_per_minute * step_minutes
        self.air.co2_ppm += drained
        if is_fan_on:
            self.air.co2_ppm -= (
                (self.air.co2_ppm - model.outdoor_co2_ppm)
                * model.fan_clear_fraction_per_minute
                * step_minutes
            )
        self.air.co2_ppm = max(model.outdoor_co2_ppm, self.air.co2_ppm)

    def _step_temperature(
        self, step_minutes: float, outdoor_c: float, is_burner_on: bool, is_fan_on: bool
    ) -> None:
        model = self.model
        self.air.temp_c += (
            (outdoor_c - self.air.temp_c) * model.thermal_coupling_per_minute * step_minutes
        )
        if is_burner_on:
            self.air.temp_c += model.burner_deg_c_per_minute * step_minutes
        if self.is_role_working(ROLE_HPS):
            self.air.temp_c += model.hps_deg_c_per_minute * step_minutes
        if self.is_role_working(ROLE_MH):
            self.air.temp_c += model.mh_deg_c_per_minute * step_minutes
        if is_fan_on:
            self.air.temp_c += (
                (outdoor_c - self.air.temp_c) * model.fan_temp_pull_per_minute * step_minutes
            )

    def _step_moisture(self, step_minutes: float, is_fan_on: bool) -> None:
        self.air.vapour_hpa += TRANSPIRATION_HPA_PER_MINUTE * step_minutes
        if is_fan_on:
            self.air.vapour_hpa -= (
                (self.air.vapour_hpa - FAN_VAPOUR_TARGET_HPA)
                * FAN_VAPOUR_CLEAR_FRACTION_PER_MINUTE
                * step_minutes
            )
        ceiling = saturation_pressure(self.air.temp_c)
        self.air.vapour_hpa = max(MINIMUM_VAPOUR_HPA, min(ceiling, self.air.vapour_hpa))

    def _step_heated_zones(self, step_minutes: float, outdoor_c: float) -> None:
        for name, zone in self.heated_zones.items():
            self.heated_zone_temps_c[name] = zone.calculate_next_temp_c(
                self.heated_zone_temps_c[name],
                outdoor_c,
                self.list_working_roles(name),
                step_minutes,
            )

    def knows_position(self, position: str) -> bool:
        return position in self.model.sites or position in self.probes

    def describe_positions(self) -> dict[str, PositionPlacement]:
        sites = {
            position: PositionPlacement(GREENHOUSE_ZONE, site.sensor)
            for position, site in self.model.sites.items()
        }
        probes = {
            position: PositionPlacement(probe.zone, probe.sensor)
            for position, probe in self.probes.items()
        }
        return {**sites, **probes}

    def read(self, position: str) -> SiteReading | ProbeReading:
        if position in self.probes:
            return self._read_probe(self.probes[position])
        return self._read_site(position)

    def _read_probe(self, probe: Probe) -> ProbeReading:
        temp_c = self.heated_zone_temps_c[probe.zone] + probe.temp_offset_c
        return ProbeReading(temperature_c=round(temp_c, 2))

    def _read_site(self, position: str) -> SiteReading:
        site = self.model.sites[position]
        temp_c = self.air.temp_c + site.temp_offset_c
        # Scaled by enrichment, not a flat offset, so no site reads below outdoor air at rest.
        enrichment = max(0.0, self.air.co2_ppm - self.model.outdoor_co2_ppm)
        co2_ppm = self.model.outdoor_co2_ppm + enrichment * (1.0 + site.co2_gradient_fraction)
        humidity_pct = 100.0 * self.air.vapour_hpa / saturation_pressure(temp_c)
        return SiteReading(
            co2_ppm=round(co2_ppm, 1),
            temperature_c=round(temp_c, 2),
            humidity_pct=round(max(0.0, min(100.0, humidity_pct)), 2),
        )


def reject_fixtures_outside_known_zones(
    fixtures: list[Fixture], heated_zones: dict[str, HeatedZone]
) -> None:
    known_zones = {GREENHOUSE_ZONE, *heated_zones}
    stray_fixtures = [fixture for fixture in fixtures if fixture.zone not in known_zones]
    if stray_fixtures:
        raise ValueError(f"fixtures wired to zones the world does not model: {stray_fixtures}")
    unmodelled_heat_sources = [
        fixture
        for fixture in fixtures
        if is_heat_source(fixture) and not is_heat_source_modelled(fixture, heated_zones)
    ]
    if unmodelled_heat_sources:
        raise ValueError(
            f"heat sources wired to zones that do not model them: {unmodelled_heat_sources}"
        )


def is_heat_source(fixture: Fixture) -> bool:
    return fixture.role in HEAT_SOURCE_ROLES


def is_heat_source_modelled(fixture: Fixture, heated_zones: dict[str, HeatedZone]) -> bool:
    zone = heated_zones.get(fixture.zone)
    return zone is not None and fixture.role in zone.heat_source_deg_c_per_minute
