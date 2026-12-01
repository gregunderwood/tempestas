"""Zones kept above freezing by a heater and heat tape: each its own air, read by DS18B20 probes."""

from __future__ import annotations

import json
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path

from .measured import list_named_sections, read_measured_value

ROLE_HEATER = "heater"
ROLE_HEAT_TAPE = "heat_tape"
HEAT_SOURCE_ROLES = (ROLE_HEATER, ROLE_HEAT_TAPE)


@dataclass(frozen=True)
class Probe:
    position: str
    zone: str
    temp_offset_c: float
    # The real probe this position stands for, as `<node>/<sensor>`, so a snapshot finds it.
    sensor: str | None = None


@dataclass(frozen=True)
class ProbeReading:
    """A DS18B20 measures temperature and nothing else, so nothing else is reported."""

    temperature_c: float


@dataclass(frozen=True)
class HeatedZone:
    name: str
    heat_loss_per_minute: float
    # Only part of a zone faces outdoors: ground under the pumphouse, house over the crawlspace.
    outdoor_share: float
    sheltered_side_temp_c: float
    heat_source_deg_c_per_minute: dict[str, float]
    probes: dict[str, Probe]

    def calculate_surroundings_c(self, outdoor_c: float) -> float:
        return (
            self.outdoor_share * outdoor_c + (1.0 - self.outdoor_share) * self.sheltered_side_temp_c
        )

    def calculate_next_temp_c(
        self,
        temp_c: float,
        outdoor_c: float,
        running_roles: Collection[str],
        step_minutes: float,
    ) -> float:
        loss_c = (
            (self.calculate_surroundings_c(outdoor_c) - temp_c)
            * self.heat_loss_per_minute
            * step_minutes
        )
        gain_c = sum(
            deg_c_per_minute * step_minutes
            for role, deg_c_per_minute in self.heat_source_deg_c_per_minute.items()
            if role in running_roles
        )
        return temp_c + loss_c + gain_c


def load_heated_zones(path: str | Path) -> dict[str, HeatedZone]:
    model_file = json.loads(Path(path).read_text())
    return {
        name: read_heated_zone(name, zone_section)
        for name, zone_section in list_named_sections(model_file["zones"]).items()
    }


def read_heated_zone(name: str, zone_section: dict) -> HeatedZone:
    heat_sources = list_named_sections(zone_section["heat_sources"])
    unknown_roles = set(heat_sources) - set(HEAT_SOURCE_ROLES)
    if unknown_roles:
        raise ValueError(f"zone {name!r} has heat sources the world cannot model: {unknown_roles}")
    return HeatedZone(
        name=name,
        heat_loss_per_minute=read_measured_value(zone_section, "heat_loss_per_minute"),
        outdoor_share=read_measured_value(zone_section, "outdoor_share"),
        sheltered_side_temp_c=read_measured_value(zone_section, "sheltered_side_temp_c"),
        heat_source_deg_c_per_minute={
            role: read_measured_value(source_section)
            for role, source_section in heat_sources.items()
        },
        probes={
            position: Probe(
                position=position,
                zone=name,
                temp_offset_c=read_measured_value(probe_section, "temp_offset_c"),
                sensor=probe_section.get("sensor"),
            )
            for position, probe_section in list_named_sections(zone_section["probes"]).items()
        },
    )
