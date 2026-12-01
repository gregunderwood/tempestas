"""List a replayed night's relay transitions next to the ones the real site recorded."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from dataclasses import dataclass
from datetime import datetime, tzinfo
from pathlib import Path
from urllib.parse import urlencode

from .server import LOCAL_TZ, RECORDED_READINGS
from .site_snapshot import iter_snapshot_lines

RECORDED_TRANSITIONS_TABLE = "pin_transitions"
DEFAULT_WORLD_URL = "http://127.0.0.1:7100"
DEFAULT_SERVER_URL = "http://127.0.0.1:7010"
TRANSITIONS_PATH = "/api/devices/transitions"
MAX_TRANSITIONS = 10_000
REQUEST_TIMEOUT_S = 10.0
EXIT_REFUSED = 2
TIME_FORMAT = "%Y-%m-%d %H:%M:%S"
LINE_WIDTH = 30
STATE_WIDTH = 10


@dataclass(frozen=True)
class Transition:
    observed_at: datetime
    node_id: str
    pin: int
    role: str | None
    state: str

    @property
    def line(self) -> str:
        return f"{self.node_id}:{self.pin} {self.role or 'no device'}"


@dataclass(frozen=True)
class Window:
    start: datetime
    end: datetime

    def contains(self, moment: datetime) -> bool:
        return self.start <= moment < self.end


def describe_state(energised: bool | None) -> str:
    if energised is None:
        return "unknown"
    return "on" if energised else "off"


def read_transition(row: dict) -> Transition:
    """Takes the snapshot's column names and the API's alike."""
    return Transition(
        observed_at=datetime.fromisoformat(read_either(row, "observed_at", "observedAt")),
        node_id=read_either(row, "node_id", "nodeId"),
        pin=int(row["pin"]),
        role=row.get("role"),
        state=describe_state(row.get("energised")),
    )


def read_either(row: dict, snapshot_column: str, api_field: str):
    return row[snapshot_column] if snapshot_column in row else row[api_field]


def list_recorded_transitions(snapshot_path: Path, window: Window) -> list[Transition]:
    transitions = [
        read_transition(line["row"])
        for line in iter_snapshot_lines(snapshot_path)
        if line.get("table") == RECORDED_TRANSITIONS_TABLE
    ]
    return sorted(
        (transition for transition in transitions if window.contains(transition.observed_at)),
        key=lambda transition: transition.observed_at,
    )


def list_virtual_transitions(api_rows: list[dict], window: Window) -> list[Transition]:
    transitions = [read_transition(row) for row in api_rows]
    return [transition for transition in transitions if window.contains(transition.observed_at)]


def render_side_by_side(
    recorded: list[Transition], virtual: list[Transition], local_zone: tzinfo
) -> list[str]:
    tagged = sorted(
        [(transition, True) for transition in recorded]
        + [(transition, False) for transition in virtual],
        key=lambda pair: (pair[0].observed_at, not pair[1]),
    )
    lines = [
        f"{'time':<19}  {'line':<{LINE_WIDTH}}  {'recorded':<{STATE_WIDTH}}  virtual",
    ]
    for transition, is_recorded in tagged:
        local_time = transition.observed_at.astimezone(local_zone).strftime(TIME_FORMAT)
        recorded_state = transition.state if is_recorded else ""
        virtual_state = "" if is_recorded else transition.state
        lines.append(
            f"{local_time:<19}  {transition.line:<{LINE_WIDTH}}  "
            f"{recorded_state:<{STATE_WIDTH}}  {virtual_state}".rstrip()
        )
    return lines


def fetch_json(url: str):
    with urllib.request.urlopen(url, timeout=REQUEST_TIMEOUT_S) as response:
        return json.loads(response.read())


def read_replayed_night(world_url: str) -> Window:
    world = fetch_json(f"{world_url.rstrip('/')}/world")
    if world.get("readings") != RECORDED_READINGS:
        raise ValueError(f"the world at {world_url} is not replaying a snapshot's readings")
    night = world["replayed_night"]
    return Window(datetime.fromisoformat(night["start"]), datetime.fromisoformat(night["end"]))


def fetch_virtual_transitions(server_url: str, window: Window) -> list[dict]:
    query = urlencode(
        {"from": window.start.isoformat(), "to": window.end.isoformat(), "limit": MAX_TRANSITIONS}
    )
    return fetch_json(f"{server_url.rstrip('/')}{TRANSITIONS_PATH}?{query}")


def parse_arguments(command_line: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="tempestas-compare-transitions", description=__doc__)
    parser.add_argument("snapshot", type=Path, help="the snapshot the sandbox is replaying")
    parser.add_argument("--world", default=DEFAULT_WORLD_URL, help="the replaying world")
    parser.add_argument("--server", default=DEFAULT_SERVER_URL, help="the virtual leader")
    return parser.parse_args(command_line)


def main(command_line: list[str] | None = None) -> int:
    arguments = parse_arguments(command_line)
    try:
        window = read_replayed_night(arguments.world)
    except ValueError as error:
        print(error, file=sys.stderr)
        return EXIT_REFUSED
    recorded = list_recorded_transitions(arguments.snapshot, window)
    virtual = list_virtual_transitions(fetch_virtual_transitions(arguments.server, window), window)
    print(f"replayed night {window.start.isoformat()} to {window.end.isoformat()}")
    print(f"{len(recorded)} recorded transitions, {len(virtual)} virtual")
    for line in render_side_by_side(recorded, virtual, LOCAL_TZ):
        print(line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
