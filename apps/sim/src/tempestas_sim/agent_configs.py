"""Write one simulated agent's config per node of a site snapshot, for tools/sandbox/up.sh."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from .environment_plan import AgentPlan, SensorPlacement, plan_environment
from .heated_zones import load_heated_zones
from .site_snapshot import SnapshotError, read_site_snapshot
from .world import Model

SIM_ROOT = Path(__file__).resolve().parents[2]
PRODUCTION_ENVIRONMENT = "production"
ENVIRONMENT_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
NODE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*$")
NODE_LIST_FILE = "nodes"
AGENT_DEADMAN_S = 30.0
EXIT_REFUSED = 2


def is_virtual_environment_name(name: str) -> bool:
    return bool(ENVIRONMENT_NAME_PATTERN.match(name)) and name != PRODUCTION_ENVIRONMENT


# A node id names files and broker ACL lines in up.sh, so it must be a plain slug.
def refuse_unsafe_node_ids(agents: list[AgentPlan]) -> None:
    unsafe = [agent.node_id for agent in agents if not NODE_ID_PATTERN.match(agent.node_id)]
    if unsafe:
        raise SnapshotError(f"node ids that are not plain slugs: {', '.join(map(repr, unsafe))}")


def quote(text: str) -> str:
    # A JSON string is a valid TOML basic string.
    return json.dumps(text)


def render_agent_config(agent: AgentPlan, environment: str, mqtt_url: str, world_url: str) -> str:
    if not is_virtual_environment_name(environment):
        raise ValueError(f"{environment!r} is not a virtual environment's name")
    lines = [
        f"# The simulated {agent.node_id}, written from a site snapshot by up.sh.",
        f"node_id = {quote(agent.node_id)}",
        f"kind = {quote(agent.kind)}",
        f"environment = {quote(environment)}",
        f"deadman_s = {AGENT_DEADMAN_S}",
        "",
        "[mqtt]",
        f"url = {quote(mqtt_url)}",
        "",
        "[sensor]",
        'kind = "world"',
        f"sample_interval_s = {agent.sample_interval_s}",
        "",
        "[world]",
        f"url = {quote(world_url)}",
        f"sensors = [{', '.join(render_world_sensor(sensor) for sensor in agent.sensors)}]",
        "",
        "[gpio]",
        f"lines = [{', '.join(str(pin) for pin in agent.pins)}]",
        "",
        "[gpio.failsafe]",
        *(f"{pin} = {level}" for pin, level in agent.failsafe.items()),
    ]
    return "\n".join(lines) + "\n"


def render_world_sensor(sensor: SensorPlacement) -> str:
    metrics = ", ".join(quote(metric) for metric in sensor.metrics)
    return (
        f"{{ sensor_id = {quote(sensor.sensor_id)}, kind = {quote(sensor.kind)}, "
        f"position = {quote(sensor.position)}, metrics = [{metrics}] }}"
    )


def parse_arguments(command_line: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="tempestas-agent-configs", description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--environment", required=True)
    parser.add_argument("--mqtt-url", required=True)
    parser.add_argument("--world-url", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--model", type=Path, default=SIM_ROOT / "greenhouse-model.json")
    parser.add_argument("--zones", type=Path, default=SIM_ROOT / "heated-zones-model.json")
    return parser.parse_args(command_line)


def write_agent_configs(arguments: argparse.Namespace) -> list[str]:
    plan = plan_environment(
        read_site_snapshot(arguments.snapshot),
        Model.load(arguments.model),
        load_heated_zones(arguments.zones),
    )
    refuse_unsafe_node_ids(plan.agents)
    arguments.out.mkdir(parents=True, exist_ok=True)
    for agent in plan.agents:
        config = render_agent_config(
            agent, arguments.environment, arguments.mqtt_url, arguments.world_url
        )
        (arguments.out / f"agent-{agent.node_id}.toml").write_text(config)
    node_ids = [agent.node_id for agent in plan.agents]
    (arguments.out / NODE_LIST_FILE).write_text("".join(f"{node_id}\n" for node_id in node_ids))
    for warning in plan.warnings:
        print(f"warning: {warning}", file=sys.stderr)
    return node_ids


def main(command_line: list[str] | None = None) -> int:
    arguments = parse_arguments(command_line)
    if not is_virtual_environment_name(arguments.environment):
        print(
            f"--environment {arguments.environment!r} is not a virtual environment's name",
            file=sys.stderr,
        )
        return EXIT_REFUSED
    try:
        node_ids = write_agent_configs(arguments)
    except SnapshotError as error:
        print(f"cannot use {arguments.snapshot}: {error}", file=sys.stderr)
        return EXIT_REFUSED
    print(f"wrote {len(node_ids)} agent configs to {arguments.out}: {' '.join(node_ids)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
