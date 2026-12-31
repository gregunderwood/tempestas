"""A virtual environment built from a site snapshot: its world, its agents and its first minute."""

from __future__ import annotations

import dataclasses
import gzip
import json
import tomllib
from pathlib import Path

import pytest

from tempestas_sim.agent_configs import main as write_agent_configs
from tempestas_sim.agent_configs import refuse_unsafe_node_ids, render_agent_config
from tempestas_sim.environment_plan import calculate_failsafe_level, plan_environment
from tempestas_sim.heated_zones import load_heated_zones
from tempestas_sim.sample_site import SAMPLE_PATH, write_sample
from tempestas_sim.site_snapshot import SnapshotError, read_site_snapshot
from tempestas_sim.world import CONTACT_NORMALLY_CLOSED, ROLE_NONE, Model, World

SIM_ROOT = Path(__file__).resolve().parents[1]
MODEL = Model.load(SIM_ROOT / "greenhouse-model.json")
HEATED_ZONES = load_heated_zones(SIM_ROOT / "heated-zones-model.json")
ACTIVE_LOW = 0
ACTIVE_HIGH = 1


@pytest.fixture(scope="module")
def sample_plan():
    return plan_environment(read_site_snapshot(SAMPLE_PATH), MODEL, HEATED_ZONES)


def build_world(plan) -> World:
    world = World(
        plan.extend_model(MODEL),
        plan.fixtures,
        air=plan.air,
        heated_zones=plan.extend_heated_zones(HEATED_ZONES),
    )
    world.heated_zone_temps_c.update(plan.heated_zone_temps_c)
    return world


def write_snapshot(path: Path, lines: list[dict]) -> Path:
    with gzip.open(path, "wt") as snapshot_file:
        for line in lines:
            snapshot_file.write(json.dumps(line) + "\n")
    return path


def header(**changes) -> dict:
    return {"kind": "header", "schemaVersion": 2, "sourceController": "test-site", **changes}


def zone_row(zone_id: str, slug: str) -> dict:
    return {"kind": "row", "table": "zones", "row": {"id": zone_id, "slug": slug}}


def node_row(node_id: str, slug: str, zone_id: str | None, capabilities: dict, **changes) -> dict:
    row = {
        "id": node_id,
        "slug": slug,
        "kind": "rpi",
        "status": "admitted",
        "zone_id": zone_id,
        "capabilities": capabilities,
        **changes,
    }
    return {"kind": "row", "table": "nodes", "row": row}


def device_row(node_id: str, zone_id: str, gpio: int, role: str | None, on_level: int) -> dict:
    row = {
        "node_id": node_id,
        "zone_id": zone_id,
        "name": f"{role} on {gpio}",
        "gpio": gpio,
        "role": role,
        "on_level": on_level,
    }
    return {"kind": "row", "table": "devices", "row": row}


END = {"kind": "end", "rowCounts": {}, "durationMs": 0}


def test_the_committed_sample_is_what_its_generator_writes(tmp_path: Path) -> None:
    regenerated = tmp_path / "sample-site.jsonl.gz"
    write_sample(regenerated)

    # Compared unzipped, since another zlib may compress the same lines differently.
    assert gzip.decompress(regenerated.read_bytes()) == gzip.decompress(SAMPLE_PATH.read_bytes()), (
        "run `uv run python -m tempestas_sim.sample_site` after changing sample_site.py"
    )


def test_a_snapshot_in_the_first_format_still_reads(tmp_path: Path) -> None:
    first_format_header = {"kind": "header", "schemaVersion": 1, "sourceBox": "test-site"}
    path = write_snapshot(
        tmp_path / "first.jsonl.gz", [first_format_header, zone_row("zone-1", "greenhouse"), END]
    )

    snapshot = read_site_snapshot(path)

    assert snapshot.source_controller == "test-site"
    assert snapshot.find_zone_slug("zone-1") == "greenhouse"


def test_a_snapshot_in_an_unknown_format_is_refused(tmp_path: Path) -> None:
    path = write_snapshot(tmp_path / "future.jsonl.gz", [header(schemaVersion=3), END])

    with pytest.raises(SnapshotError, match="format 3"):
        read_site_snapshot(path)


def test_a_snapshot_cut_short_is_refused(tmp_path: Path) -> None:
    path = write_snapshot(tmp_path / "short.jsonl.gz", [header()])

    with pytest.raises(SnapshotError, match="cut short"):
        read_site_snapshot(path)


def test_a_file_without_its_header_is_refused(tmp_path: Path) -> None:
    path = write_snapshot(tmp_path / "headless.jsonl.gz", [END])

    with pytest.raises(SnapshotError, match="header"):
        read_site_snapshot(path)


def test_every_node_gets_an_agent_with_its_own_slug_pins_and_sensors(sample_plan) -> None:
    agents = {agent.node_id: agent for agent in sample_plan.agents}

    assert set(agents) == {"north-pi", "south-pi", "shed-pi"}
    assert agents["south-pi"].pins == (21, 20, 26, 12)
    assert [sensor.sensor_id for sensor in agents["shed-pi"].sensors] == ["pipes", "air"]
    assert agents["shed-pi"].sensors[0].metrics == ("temperature",)


def test_every_pin_claims_at_the_level_that_releases_its_relay(sample_plan) -> None:
    agents = {agent.node_id: agent for agent in sample_plan.agents}

    assert agents["north-pi"].failsafe == {5: 1}
    assert agents["south-pi"].failsafe == {21: 1, 20: 1, 26: 0, 12: 1}, "BCM 26 is active-HIGH"
    assert agents["shed-pi"].failsafe == {5: 1, 6: 1}, "the heaters fail on through NC"


def test_a_heater_hangs_off_an_nc_contact_so_a_released_relay_heats(sample_plan) -> None:
    heaters = [fixture for fixture in sample_plan.fixtures if fixture.zone == "pumphouse"]

    assert {fixture.role for fixture in heaters} == {"heater", "heat_tape"}
    assert all(fixture.contact == CONTACT_NORMALLY_CLOSED for fixture in heaters)
    assert calculate_failsafe_level(ACTIVE_HIGH, "heater") == ACTIVE_HIGH
    assert calculate_failsafe_level(ACTIVE_LOW, "co2_generator") == ACTIVE_HIGH


def test_a_pin_with_no_device_drives_nothing(sample_plan) -> None:
    spare = next(
        fixture
        for fixture in sample_plan.fixtures
        if (fixture.node_id, fixture.pin) == ("south-pi", 12)
    )

    assert spare.role == ROLE_NONE


def test_the_world_starts_from_the_last_real_reading(sample_plan) -> None:
    world = build_world(sample_plan)

    north = world.read("north-pi-scd4x-0")
    assert north.co2_ppm == pytest.approx(1490, abs=1)
    assert north.temperature_c == pytest.approx(18.55, abs=0.01)
    assert world.read("shed-pi-pipes").temperature_c == pytest.approx(4.59, abs=0.01)


def test_the_sample_world_runs_and_its_relays_switch(sample_plan) -> None:
    world = build_world(sample_plan)

    world.set_level("north-pi", 5, ACTIVE_LOW)
    world.step(minutes=10, minute_of_day=12 * 60)

    assert world.is_role_running("co2_generator")
    assert world.read("north-pi-scd4x-0").co2_ppm > 1490


def test_a_measured_sensor_keeps_its_measured_place_in_the_world(tmp_path: Path) -> None:
    capabilities = {"sensors": [{"sensorId": "scd4x-0", "metrics": ["co2"]}]}
    path = write_snapshot(
        tmp_path / "measured.jsonl.gz",
        [
            header(),
            zone_row("zone-1", "greenhouse"),
            node_row("node-1", "greenhouse", "zone-1", capabilities),
            END,
        ],
    )

    plan = plan_environment(read_site_snapshot(path), MODEL, HEATED_ZONES)

    assert plan.agents[0].sensors[0].position == "canopy"
    assert plan.added_sites == {}


def test_a_zone_the_world_does_not_model_is_said_out_loud_and_switches_nothing(
    tmp_path: Path,
) -> None:
    capabilities = {
        "sensors": [{"sensorId": "probe", "metrics": ["temperature"]}],
        "gpio": {"pins": [4]},
    }
    path = write_snapshot(
        tmp_path / "barn.jsonl.gz",
        [
            header(),
            zone_row("zone-1", "barn"),
            node_row("node-1", "barn-pi", "zone-1", capabilities),
            device_row("node-1", "zone-1", 4, "heater", ACTIVE_HIGH),
            END,
        ],
    )

    plan = plan_environment(read_site_snapshot(path), MODEL, HEATED_ZONES)

    assert plan.fixtures[0].role == ROLE_NONE
    assert plan.fixtures[0].contact == CONTACT_NORMALLY_CLOSED
    assert len(plan.warnings) == 2
    build_world(plan)


def test_a_disabled_node_gets_no_agent(tmp_path: Path) -> None:
    path = write_snapshot(
        tmp_path / "disabled.jsonl.gz",
        [header(), node_row("node-1", "old-pi", None, {"sensors": []}, status="disabled"), END],
    )

    plan = plan_environment(read_site_snapshot(path), MODEL, HEATED_ZONES)

    assert plan.agents == []


def test_an_agent_config_names_the_virtual_environment_and_reads_the_world(sample_plan) -> None:
    shed = next(agent for agent in sample_plan.agents if agent.node_id == "shed-pi")

    config = tomllib.loads(
        render_agent_config(shed, "layout-trial", "mqtt://127.0.0.1:1883", "http://127.0.0.1:7100")
    )

    assert config["environment"] == "layout-trial"
    assert config["sensor"]["kind"] == "world"
    assert config["world"]["sensors"][1] == {
        "sensor_id": "air",
        "kind": "ds18b20",
        "position": "shed-pi-air",
        "metrics": ["temperature"],
    }
    assert config["gpio"]["failsafe"] == {"5": 1, "6": 1}


@pytest.mark.parametrize("environment", ["production", "Not A Name", ""])
def test_no_agent_config_is_written_for_production_or_a_bad_name(
    sample_plan, environment: str
) -> None:
    with pytest.raises(ValueError):
        render_agent_config(sample_plan.agents[0], environment, "mqtt://x", "http://x")


@pytest.mark.parametrize("node_id", ["../etc", "north pi", "North-Pi", "-north", ""])
def test_a_node_id_that_is_not_a_plain_slug_is_refused(sample_plan, node_id: str) -> None:
    unsafe = dataclasses.replace(sample_plan.agents[0], node_id=node_id)

    with pytest.raises(SnapshotError):
        refuse_unsafe_node_ids([unsafe])


def test_the_command_writes_a_config_per_node_and_the_node_list(tmp_path: Path) -> None:
    exit_code = write_agent_configs(
        [
            str(SAMPLE_PATH),
            "--environment",
            "sandbox",
            "--mqtt-url",
            "mqtt://127.0.0.1:1883",
            "--world-url",
            "http://127.0.0.1:7100",
            "--out",
            str(tmp_path),
        ]
    )

    assert exit_code == 0
    assert (tmp_path / "nodes").read_text().split() == ["north-pi", "south-pi", "shed-pi"]
    assert (tmp_path / "agent-north-pi.toml").exists()


def test_the_command_refuses_production(tmp_path: Path) -> None:
    exit_code = write_agent_configs(
        [
            str(SAMPLE_PATH),
            "--environment",
            "production",
            "--mqtt-url",
            "mqtt://127.0.0.1:1883",
            "--world-url",
            "http://127.0.0.1:7100",
            "--out",
            str(tmp_path),
        ]
    )

    assert exit_code != 0
    assert not (tmp_path / "nodes").exists()
