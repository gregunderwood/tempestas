"""The zones that fail on: get the polarity wrong and a simulation passes what hardware fails."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import datetime
from pathlib import Path

import pytest

from tempestas_sim.clock import SimClock
from tempestas_sim.heated_zones import ROLE_HEAT_TAPE, ROLE_HEATER, load_heated_zones
from tempestas_sim.server import LOCAL_TZ, Simulation
from tempestas_sim.world import (
    CONTACT_NORMALLY_CLOSED,
    MINUTES_PER_DAY,
    Air,
    Fixture,
    Model,
    World,
)

SIM_ROOT = Path(__file__).resolve().parents[1]
GREENHOUSE_MODEL_PATH = SIM_ROOT / "greenhouse-model.json"
HEATED_ZONES_MODEL_PATH = SIM_ROOT / "heated-zones-model.json"

RELAY_COIL_ENERGISED_LEVEL = 0
RELAY_COIL_DE_ENERGISED_LEVEL = 1

PUMPHOUSE_HEATER = ("patji", 5)
PUMPHOUSE_HEAT_TAPE = ("patji", 6)
CRAWLSPACE_HEATER = ("braize", 20)
CRAWLSPACE_HEAT_TAPE = ("braize", 18)
HEAT_LINES = (PUMPHOUSE_HEATER, PUMPHOUSE_HEAT_TAPE, CRAWLSPACE_HEATER, CRAWLSPACE_HEAT_TAPE)
# As on the real site: each heat source hangs off an NC contact, so a released relay heats.
HEAT_FIXTURES = [
    Fixture(*PUMPHOUSE_HEATER, ROLE_HEATER, 1, "pumphouse", CONTACT_NORMALLY_CLOSED),
    Fixture(*PUMPHOUSE_HEAT_TAPE, ROLE_HEAT_TAPE, 1, "pumphouse", CONTACT_NORMALLY_CLOSED),
    Fixture(*CRAWLSPACE_HEATER, ROLE_HEATER, 1, "crawlspace", CONTACT_NORMALLY_CLOSED),
    Fixture(*CRAWLSPACE_HEAT_TAPE, ROLE_HEAT_TAPE, 1, "crawlspace", CONTACT_NORMALLY_CLOSED),
]

COLD_NIGHT_MEAN_C = -12.0
COLD_NIGHT_SWING_C = 5.0
EVENING_MINUTE = 20 * 60
MIDNIGHT_MINUTE = 0
NOON_MINUTE = 12 * 60
ZONE_START_C = 8.0
MINUTES_PER_HOUR = 60


def build_cold_site() -> World:
    return World(
        Model.load(GREENHOUSE_MODEL_PATH),
        HEAT_FIXTURES,
        air=Air(co2_ppm=500.0, temp_c=15.0, vapour_hpa=10.0),
        outdoor_mean_c=COLD_NIGHT_MEAN_C,
        outdoor_swing_c=COLD_NIGHT_SWING_C,
        heated_zones=load_heated_zones(HEATED_ZONES_MODEL_PATH),
        heated_zone_start_c=ZONE_START_C,
    )


@pytest.fixture
def site() -> World:
    return build_cold_site()


def set_heat_lines(world: World, level: int) -> None:
    for node_id, pin in HEAT_LINES:
        world.set_level(node_id, pin, level)


def run_hours(world: World, hours: int, start_minute: float) -> float:
    for hour in range(hours):
        minute_of_day = (start_minute + hour * MINUTES_PER_HOUR) % MINUTES_PER_DAY
        world.step(minutes=MINUTES_PER_HOUR, minute_of_day=minute_of_day)
    return (start_minute + hours * MINUTES_PER_HOUR) % MINUTES_PER_DAY


def read_temperature(world: World, position: str) -> float:
    return world.read(position).temperature_c


def run_and_read(world: World, position: str) -> float:
    run_hours(world, hours=4, start_minute=EVENING_MINUTE)
    return read_temperature(world, position)


def test_a_de_energised_heater_relay_heats_the_zone(site: World) -> None:
    set_heat_lines(site, RELAY_COIL_ENERGISED_LEVEL)
    site.set_level(*PUMPHOUSE_HEATER, RELAY_COIL_DE_ENERGISED_LEVEL)

    assert site.is_role_running(ROLE_HEATER, zone="pumphouse") is True
    de_energised_relay_temp_c = run_and_read(site, "pumphouse-air-1")

    energised_relay_world = build_cold_site()
    set_heat_lines(energised_relay_world, RELAY_COIL_ENERGISED_LEVEL)
    assert energised_relay_world.is_role_running(ROLE_HEATER, zone="pumphouse") is False
    energised_relay_temp_c = run_and_read(energised_relay_world, "pumphouse-air-1")

    assert de_energised_relay_temp_c > energised_relay_temp_c + 1.0


def test_a_line_nobody_wrote_is_unknown_and_its_heater_still_runs(site: World) -> None:
    assert site.levels[PUMPHOUSE_HEATER] is None
    assert site.is_role_running(ROLE_HEATER, zone="pumphouse") is True
    assert site.is_role_running(ROLE_HEAT_TAPE, zone="crawlspace") is True

    unwritten_temp_c = run_and_read(site, "pumphouse-air-1")

    energised_relay_world = build_cold_site()
    set_heat_lines(energised_relay_world, RELAY_COIL_ENERGISED_LEVEL)
    energised_relay_temp_c = run_and_read(energised_relay_world, "pumphouse-air-1")

    assert all(site.levels[key] is None for key in HEAT_LINES)
    assert unwritten_temp_c > energised_relay_temp_c + 1.0


def test_an_nc_load_and_an_no_load_disagree_about_an_unwritten_line() -> None:
    nc_heater = Fixture("patji", 5, ROLE_HEATER, on_level=1, contact=CONTACT_NORMALLY_CLOSED)
    no_burner = Fixture("elantris", 5, "co2_generator", on_level=0)
    assert nc_heater.is_running(None) is True
    assert no_burner.is_running(None) is False


def test_a_zone_cools_on_a_cold_night_and_recovers_when_its_heat_runs(site: World) -> None:
    set_heat_lines(site, RELAY_COIL_ENERGISED_LEVEL)
    evening = {position: read_temperature(site, position) for position in site.probes}

    midnight = run_hours(site, hours=4, start_minute=EVENING_MINUTE)
    small_hours = {position: read_temperature(site, position) for position in site.probes}
    for position, evening_temp_c in evening.items():
        assert small_hours[position] < evening_temp_c - 3.0, position

    set_heat_lines(site, RELAY_COIL_DE_ENERGISED_LEVEL)
    run_hours(site, hours=4, start_minute=midnight)
    for position, small_hours_temp_c in small_hours.items():
        assert read_temperature(site, position) > small_hours_temp_c + 3.0, position


def test_one_zone_heater_does_not_warm_the_other(site: World) -> None:
    set_heat_lines(site, RELAY_COIL_ENERGISED_LEVEL)
    site.set_level(*PUMPHOUSE_HEATER, RELAY_COIL_DE_ENERGISED_LEVEL)
    run_hours(site, hours=4, start_minute=EVENING_MINUTE)

    without_heat = build_cold_site()
    set_heat_lines(without_heat, RELAY_COIL_ENERGISED_LEVEL)
    run_hours(without_heat, hours=4, start_minute=EVENING_MINUTE)

    assert read_temperature(site, "crawlspace-air") == read_temperature(
        without_heat, "crawlspace-air"
    )


def test_a_cold_night_is_cold_everywhere_at_once(site: World) -> None:
    set_heat_lines(site, RELAY_COIL_ENERGISED_LEVEL)
    noon = build_cold_site()
    set_heat_lines(noon, RELAY_COIL_ENERGISED_LEVEL)

    run_hours(site, hours=3, start_minute=MIDNIGHT_MINUTE)
    run_hours(noon, hours=3, start_minute=NOON_MINUTE)

    for position in ("pumphouse-pipes", "crawlspace-air"):
        assert read_temperature(site, position) < read_temperature(noon, position), position
    assert site.air.temp_c < noon.air.temp_c


def test_a_probe_reports_only_temperature() -> None:
    simulation = Simulation(build_cold_site(), SimClock(datetime(2026, 12, 1, tzinfo=LOCAL_TZ)))
    reading = simulation.read_position("crawlspace-air")
    assert set(reading) == {"position", "temperature_c", "sim_time"}
    assert reading["temperature_c"] == pytest.approx(ZONE_START_C)


def test_the_world_knows_a_probe_position_and_not_a_made_up_one() -> None:
    world = build_cold_site()
    assert world.knows_position("pumphouse-pipes")
    assert not world.knows_position("woodshed-air")


def test_the_world_snapshot_shows_each_heated_zone() -> None:
    simulation = Simulation(build_cold_site(), SimClock(datetime(2026, 12, 1, tzinfo=LOCAL_TZ)))
    snapshot = simulation.take_snapshot()
    assert set(snapshot["heated_zones"]) == {"pumphouse", "crawlspace"}
    assert "pumphouse-pipes" in snapshot["probes"]
    patji_heater = next(
        line for line in snapshot["lines"] if (line["node_id"], line["pin"]) == PUMPHOUSE_HEATER
    )
    assert patji_heater["level"] is None
    assert patji_heater["running"] is True


def test_a_fixture_in_a_zone_the_world_does_not_model_is_refused() -> None:
    stray_heater = Fixture("patji", 5, ROLE_HEATER, on_level=1, zone="woodshed")
    with pytest.raises(ValueError, match="woodshed"):
        World(Model.load(GREENHOUSE_MODEL_PATH), [stray_heater])


def test_a_heater_in_a_zone_that_does_not_model_it_is_refused() -> None:
    heated_zones = load_heated_zones(HEATED_ZONES_MODEL_PATH)
    pumphouse = heated_zones["pumphouse"]
    heated_zones["pumphouse"] = replace(
        pumphouse,
        heat_source_deg_c_per_minute={
            role: rate
            for role, rate in pumphouse.heat_source_deg_c_per_minute.items()
            if role != ROLE_HEATER
        },
    )
    heater = Fixture("patji", 5, ROLE_HEATER, on_level=1, zone="pumphouse")
    with pytest.raises(ValueError, match="do not model them"):
        World(Model.load(GREENHOUSE_MODEL_PATH), [heater], heated_zones=heated_zones)


def list_measured_entries(section: dict) -> list[dict]:
    if "value" in section:
        return [section]
    return [
        entry
        for name, child in section.items()
        if isinstance(child, dict) and not name.startswith("$")
        for entry in list_measured_entries(child)
    ]


def test_every_heated_zone_constant_is_an_estimate_with_a_gap_recorded() -> None:
    model_file = json.loads(HEATED_ZONES_MODEL_PATH.read_text())
    entries = list_measured_entries(model_file["zones"])
    assert entries
    assert all(entry["source"] == "estimate" for entry in entries)
    assert "all_estimated" in model_file["known_gaps"]
