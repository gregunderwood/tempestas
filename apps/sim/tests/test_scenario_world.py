"""What a scenario does to the world: weather, a starting scene, broken sensors and relays."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import datetime
from pathlib import Path

import pytest

from tempestas_sim.clock import SimClock
from tempestas_sim.heated_zones import ROLE_HEATER, load_heated_zones
from tempestas_sim.sensor_faults import (
    FAULT_DROPS_OUT,
    FAULT_FLATLINES,
    SensorFaults,
    select_positions,
)
from tempestas_sim.server import LOCAL_TZ, Simulation, create_server
from tempestas_sim.world import (
    CONTACT_NORMALLY_CLOSED,
    ROLE_CO2,
    Air,
    Fixture,
    Model,
    PositionPlacement,
    World,
)

SIM_ROOT = Path(__file__).resolve().parents[1]
BURNER = ("elantris", 5)
BURNER_ON_LEVEL = 0
BURNER_OFF_LEVEL = 1
PUMPHOUSE_HEATER = ("patji", 5)
NOON_MINUTE = 12 * 60
NOON = datetime(2026, 11, 24, 12, 0, tzinfo=LOCAL_TZ)
FIXTURES = [
    Fixture(*BURNER, ROLE_CO2, on_level=BURNER_ON_LEVEL),
    Fixture(*PUMPHOUSE_HEATER, ROLE_HEATER, 1, "pumphouse", CONTACT_NORMALLY_CLOSED),
]


@pytest.fixture
def world() -> World:
    return World(
        Model.load(SIM_ROOT / "greenhouse-model.json"),
        FIXTURES,
        air=Air(co2_ppm=800.0, temp_c=20.0, vapour_hpa=12.0),
        heated_zones=load_heated_zones(SIM_ROOT / "heated-zones-model.json"),
    )


def test_a_scenario_weather_replaces_the_daily_curve_until_cleared(world: World) -> None:
    daily_noon_c = world.calculate_outdoor_temp_c(NOON_MINUTE)

    world.set_outdoor_temp(-20.0)
    assert world.calculate_outdoor_temp_c(NOON_MINUTE) == -20.0

    world.set_outdoor_temp(None)
    assert world.calculate_outdoor_temp_c(NOON_MINUTE) == daily_noon_c


def test_the_scene_sets_the_air_and_each_heated_zone(world: World) -> None:
    world.set_conditions(co2_ppm=1300.0, temp_c=3.5, heated_zone_temps_c={"pumphouse": 2.2})

    assert world.air.co2_ppm == 1300.0
    assert world.air.temp_c == 3.5
    assert world.heated_zone_temps_c["pumphouse"] == 2.2


def test_cold_air_cannot_hold_more_vapour_than_saturation(world: World) -> None:
    world.set_conditions(temp_c=-5.0)
    assert world.read("canopy").humidity_pct <= 100.0


def test_a_scene_naming_a_zone_the_world_does_not_model_is_refused(world: World) -> None:
    with pytest.raises(ValueError, match="no heated zone"):
        world.set_conditions(heated_zone_temps_c={"barn": 5.0})


def test_a_stuck_relay_keeps_running_whatever_its_line_is_driven_to(world: World) -> None:
    world.set_level(*BURNER, BURNER_ON_LEVEL)
    world.stick_lines("greenhouse", ROLE_CO2)

    world.set_level(*BURNER, BURNER_OFF_LEVEL)
    assert world.is_role_running(ROLE_CO2) is True
    assert world.levels[BURNER] == BURNER_OFF_LEVEL, "the coil follows; only the contact is stuck"

    world.free_lines("greenhouse", ROLE_CO2)
    assert world.is_role_running(ROLE_CO2) is False


def test_sticking_a_role_nobody_wired_is_refused(world: World) -> None:
    with pytest.raises(ValueError, match="no exhaust_fan line"):
        world.stick_lines("greenhouse", "exhaust_fan")


THIRTY_MINUTES = 30.0
NIGHT_MINUTE = 2 * 60


def run_burner_for_thirty_minutes(world: World) -> None:
    world.set_conditions(co2_ppm=900.0, temp_c=2.5)
    world.set_outdoor_temp(0.0)
    world.set_level(*BURNER, BURNER_ON_LEVEL)
    world.step(THIRTY_MINUTES, NIGHT_MINUTE)


def test_a_failed_burner_runs_its_relay_but_adds_no_heat_or_co2(world: World) -> None:
    lit_world = World(
        world.model,
        FIXTURES,
        air=Air(co2_ppm=800.0, temp_c=20.0, vapour_hpa=12.0),
        heated_zones=world.heated_zones,
    )
    run_burner_for_thirty_minutes(lit_world)
    world.fail_loads("greenhouse", ROLE_CO2)
    run_burner_for_thirty_minutes(world)

    assert world.is_role_running(ROLE_CO2) is True, "the relay still closes"
    assert world.is_role_working(ROLE_CO2) is False
    assert world.air.temp_c < 2.5, "the greenhouse cools as if nothing ran"
    assert world.air.co2_ppm < 900.0
    assert lit_world.air.temp_c > world.air.temp_c + 1.0
    assert lit_world.air.co2_ppm > world.air.co2_ppm + 1000.0


def test_a_restored_burner_heats_again(world: World) -> None:
    world.fail_loads("greenhouse", ROLE_CO2)
    world.restore_loads("greenhouse", ROLE_CO2)
    run_burner_for_thirty_minutes(world)

    assert world.air.temp_c > 2.5


def test_a_failed_heater_leaves_its_zone_to_cool(world: World) -> None:
    world.set_conditions(heated_zone_temps_c={"pumphouse": 3.0})
    world.set_outdoor_temp(-10.0)
    world.fail_loads("pumphouse", ROLE_HEATER)
    world.step(THIRTY_MINUTES, NIGHT_MINUTE)

    assert world.is_role_running(ROLE_HEATER, zone="pumphouse") is True
    assert world.heated_zone_temps_c["pumphouse"] < 3.0


def test_failing_a_load_nobody_wired_is_refused(world: World) -> None:
    with pytest.raises(ValueError, match="no exhaust_fan line"):
        world.fail_loads("greenhouse", "exhaust_fan")


PLACEMENTS = {
    "entrance": PositionPlacement("greenhouse", "north-pi/scd4x-0"),
    "canopy": PositionPlacement("greenhouse", "south-pi/scd4x-0"),
    "pumphouse-pipes": PositionPlacement("pumphouse", "shed-pi/pipes"),
    "pumphouse-air-1": PositionPlacement("pumphouse", "shed-pi/air"),
}


@pytest.mark.parametrize(
    ("selector", "positions"),
    [
        ("zone:greenhouse", ["canopy", "entrance"]),
        ("node:shed-pi", ["pumphouse-air-1", "pumphouse-pipes"]),
        ("north-pi/scd4x-0", ["entrance"]),
    ],
)
def test_a_scenario_names_sensors_by_zone_node_or_sensor(
    selector: str, positions: list[str]
) -> None:
    assert select_positions(selector, PLACEMENTS) == positions


def test_a_selector_matching_nothing_is_refused_rather_than_breaking_nothing() -> None:
    with pytest.raises(ValueError, match="no sensor"):
        select_positions("node:braize", PLACEMENTS)


def test_a_dropped_sensor_answers_a_gap_so_its_agent_publishes_nothing() -> None:
    faults = SensorFaults()
    faults.break_sensors(["entrance"], FAULT_DROPS_OUT)
    assert faults.apply("entrance", {"co2_ppm": 900.0}) == {"is_gap": True}
    assert faults.apply("canopy", {"co2_ppm": 900.0}) == {"co2_ppm": 900.0}


def test_a_flatlined_sensor_repeats_its_first_reading_until_repaired() -> None:
    faults = SensorFaults()
    faults.break_sensors(["entrance"], FAULT_FLATLINES)
    assert faults.apply("entrance", {"co2_ppm": 900.0}) == {"co2_ppm": 900.0}
    assert faults.apply("entrance", {"co2_ppm": 1200.0}) == {"co2_ppm": 900.0}

    faults.repair_sensors(["entrance"])
    assert faults.apply("entrance", {"co2_ppm": 1200.0}) == {"co2_ppm": 1200.0}


def test_an_unknown_fault_is_refused() -> None:
    with pytest.raises(ValueError, match="fault must be one of"):
        SensorFaults().break_sensors(["entrance"], "melts")


@pytest.fixture
def world_url(world: World) -> Iterator[str]:
    server = create_server(Simulation(world, SimClock(NOON)), "127.0.0.1", 0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def request_json(method: str, url: str, body: dict | None = None) -> tuple[int, dict]:
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def test_a_sensor_dropped_over_http_reads_as_a_gap_and_shows_on_the_world(world_url: str) -> None:
    status, answer = request_json(
        "POST", f"{world_url}/faults/sensor", {"sensors": "zone:greenhouse", "fault": "drops-out"}
    )
    assert status == 200
    assert "canopy" in answer["positions"]

    _status, reading = request_json("GET", f"{world_url}/sensor?position=canopy")
    assert reading["is_gap"] is True
    _status, snapshot = request_json("GET", f"{world_url}/world")
    assert snapshot["sensor_faults"]["canopy"] == FAULT_DROPS_OUT


def test_weather_conditions_and_a_stuck_relay_show_on_the_world(world_url: str) -> None:
    request_json("POST", f"{world_url}/weather", {"outdoor_c": -20})
    request_json("POST", f"{world_url}/conditions", {"heated_zones": {"pumphouse": 2.2}})
    request_json(
        "POST",
        f"{world_url}/faults/relay",
        {"zone": "pumphouse", "role": "heater", "is_stuck": True},
    )

    _status, snapshot = request_json("GET", f"{world_url}/world")
    assert snapshot["outdoor_c"] == -20
    assert snapshot["heated_zones"]["pumphouse"] == pytest.approx(2.2, abs=0.05)
    heater = next(line for line in snapshot["lines"] if line["role"] == ROLE_HEATER)
    assert heater["is_stuck"] is True


def test_a_failed_load_over_http_shows_on_the_world(world_url: str) -> None:
    status, answer = request_json(
        "POST",
        f"{world_url}/faults/load",
        {"zone": "greenhouse", "role": ROLE_CO2, "is_failed": True},
    )
    assert (status, answer) == (200, {"lines": [f"{BURNER[0]}:{BURNER[1]}"], "is_failed": True})

    _status, snapshot = request_json("GET", f"{world_url}/world")
    burner = next(line for line in snapshot["lines"] if line["role"] == ROLE_CO2)
    assert burner["is_load_failed"] is True


def test_clearing_the_weather_with_null_goes_back_to_the_daily_curve(world_url: str) -> None:
    request_json("POST", f"{world_url}/weather", {"outdoor_c": -20})
    status, answer = request_json("POST", f"{world_url}/weather", {"outdoor_c": None})
    assert status == 200
    assert answer["outdoor_c"] is None


def test_a_bad_selector_over_http_is_a_400_not_a_silent_no_op(world_url: str) -> None:
    status, _answer = request_json(
        "POST", f"{world_url}/faults/sensor", {"sensors": "node:nowhere", "fault": "drops-out"}
    )
    assert status == 400
