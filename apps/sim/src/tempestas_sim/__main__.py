"""Run the shared site: the greenhouse and the zones kept from freezing."""

from __future__ import annotations

import argparse
import sys
from datetime import datetime
from pathlib import Path

from .clock import SimClock
from .environment_plan import EnvironmentPlan, plan_environment
from .heated_zones import load_heated_zones
from .replay import Replay, find_coldest_night, find_night_holding, read_recordings
from .server import LOCAL_TZ, Simulation, create_server
from .site_snapshot import SiteSnapshot, SnapshotError, read_site_snapshot
from .world import DEFAULT_HEATED_ZONE_START_C, Air, Model, World

SIM_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PORT = 7100
CLI_START_VAPOUR_HPA = 14.0
DEFAULT_START_CO2_PPM = 700.0
DEFAULT_START_TEMP_C = 18.0
EXIT_REFUSED = 2


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="tempestas-sim", description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--model", type=Path, default=SIM_ROOT / "greenhouse-model.json")
    parser.add_argument("--zones", type=Path, default=SIM_ROOT / "heated-zones-model.json")
    parser.add_argument(
        "--snapshot", type=Path, required=True, help="the site snapshot the world is wired from"
    )
    parser.add_argument("--speed", type=float, default=1.0, help="sim minutes per real minute")
    parser.add_argument(
        "--start",
        default=None,
        help="ISO start time, local tz if naive; replay: the night holding it, else the coldest",
    )
    parser.add_argument(
        "--replay",
        action="store_true",
        help="sensors report the snapshot's recorded readings instead of the simulated air",
    )
    parser.add_argument("--co2", type=float, help="starting CO2, instead of the last reading")
    parser.add_argument("--temp", type=float, help="starting air temperature, instead of the last")
    parser.add_argument(
        "--zone-temp", type=float, help="every heated zone's start, instead of its last reading"
    )
    parser.add_argument("--outdoor-mean", type=float, default=12.0)
    parser.add_argument("--outdoor-swing", type=float, default=7.0)
    return parser.parse_args()


def parse_start(start_text: str | None) -> datetime | None:
    if not start_text:
        return None
    parsed = datetime.fromisoformat(start_text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=LOCAL_TZ)


def resolve_start(chosen_start: datetime | None, replay: Replay | None) -> datetime:
    if chosen_start:
        return chosen_start
    return replay.night.start if replay else datetime.now(tz=LOCAL_TZ)


def build_world(
    arguments: argparse.Namespace, snapshot: SiteSnapshot
) -> tuple[World, EnvironmentPlan]:
    model = Model.load(arguments.model)
    heated_zones = load_heated_zones(arguments.zones)
    plan = plan_environment(snapshot, model, heated_zones)
    for warning in plan.warnings:
        print(f"warning: {warning}")
    world = World(
        plan.extend_model(model),
        plan.fixtures,
        air=choose_starting_air(arguments, plan),
        outdoor_mean_c=arguments.outdoor_mean,
        outdoor_swing_c=arguments.outdoor_swing,
        heated_zones=plan.extend_heated_zones(heated_zones),
        heated_zone_start_c=DEFAULT_HEATED_ZONE_START_C,
    )
    world.heated_zone_temps_c.update(choose_starting_heated_zone_temps(arguments, plan, world))
    return world, plan


def build_replay(
    arguments: argparse.Namespace,
    snapshot: SiteSnapshot,
    plan: EnvironmentPlan,
    chosen_start: datetime | None,
) -> Replay | None:
    if not arguments.replay:
        return None
    recordings = read_recordings(arguments.snapshot, plan.positions_by_recorded_sensor)
    if chosen_start:
        return Replay(recordings, find_night_holding(chosen_start, snapshot, recordings, LOCAL_TZ))
    return Replay(recordings, find_coldest_night(snapshot, recordings, LOCAL_TZ))


def choose_starting_heated_zone_temps(
    arguments: argparse.Namespace, plan: EnvironmentPlan, world: World
) -> dict[str, float]:
    if arguments.zone_temp is None:
        return plan.heated_zone_temps_c
    return {name: arguments.zone_temp for name in world.heated_zones}


def choose_starting_air(arguments: argparse.Namespace, plan: EnvironmentPlan) -> Air:
    last_air = plan.air or Air(
        co2_ppm=DEFAULT_START_CO2_PPM, temp_c=DEFAULT_START_TEMP_C, vapour_hpa=CLI_START_VAPOUR_HPA
    )
    return Air(
        co2_ppm=arguments.co2 if arguments.co2 is not None else last_air.co2_ppm,
        temp_c=arguments.temp if arguments.temp is not None else last_air.temp_c,
        vapour_hpa=last_air.vapour_hpa,
    )


def print_banner(
    arguments: argparse.Namespace, start: datetime, world: World, replay: Replay | None
) -> None:
    print(f"site sim on http://{arguments.host}:{arguments.port}")
    print(f"  start {start.isoformat()}  speed {arguments.speed}x")
    if replay:
        night = replay.night
        print(
            "  replay: readings are recorded, not simulated;"
            f" night {night.start.isoformat()} to {night.end.isoformat()},"
            f" coldest {night.coldest_c} C at {night.coldest_position}"
        )
    for _key, fixture in sorted(world.fixtures.items()):
        print(
            f"  {fixture.node_id}:{fixture.pin:<3} {fixture.role:<14} ON={fixture.on_level}"
            f" {fixture.contact} {fixture.zone}"
        )


def main() -> int:
    arguments = parse_arguments()
    snapshot = read_site_snapshot(arguments.snapshot)
    world, plan = build_world(arguments, snapshot)
    chosen_start = parse_start(arguments.start)
    try:
        replay = build_replay(arguments, snapshot, plan, chosen_start)
    except SnapshotError as error:
        print(f"cannot replay {arguments.snapshot}: {error}", file=sys.stderr)
        return EXIT_REFUSED
    start = resolve_start(chosen_start, replay)
    simulation = Simulation(world, SimClock(start, speed=arguments.speed), replay)
    server = create_server(simulation, arguments.host, arguments.port)

    print_banner(arguments, start, world, replay)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopping")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
