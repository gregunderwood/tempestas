"""Play a scenario against a running virtual environment, judge it, and leave a report.

tools/sandbox/scenario.sh brings the environment up around this and takes it down after.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .expectations import Judge, Observation, appoint_judges, has_any_failed
from .scenario import (
    EVENT_HEATED_ZONE_DROPS_TO,
    EVENT_RELAY_FREES,
    EVENT_RELAY_STICKS,
    EVENT_SENSOR_DROPS_OUT,
    EVENT_SENSOR_FLATLINES,
    EVENT_SENSOR_RECOVERS,
    Scenario,
    ScenarioError,
    ScenarioEvent,
    load_scenario,
)
from .scenario_report import write_report
from .sensor_faults import FAULT_DROPS_OUT, FAULT_FLATLINES

REAL_ENVIRONMENT = "production"
POLL_SECONDS = 5.0
REQUEST_TIMEOUT_SECONDS = 5.0
SETTLE_TIMEOUT_SECONDS = 120.0
SETTLE_POLL_SECONDS = 2.0
SECONDS_PER_MINUTE = 60.0
RETAINED_LOOK_EVERY_MINUTES = 2.0
RETAINED_LOOK_SECONDS = "2"
COMMAND_TOPICS = ("gpio/set", "update", "config")
# mosquitto_sub exits 0 when a live message ends a --retained-only look, 27 when -W runs out.
LOOK_EXIT_CODES = (0, 27)
EXIT_PASSED = 0
EXIT_FAILED = 1
EXIT_REFUSED = 2


class EnvironmentClient:
    def __init__(self, world_url: str, leader_url: str) -> None:
        self.world_url = world_url.rstrip("/")
        self.leader_url = leader_url.rstrip("/")

    def read_world(self) -> dict:
        return request_json("GET", f"{self.world_url}/world")

    def read_sim_time(self) -> datetime:
        return datetime.fromisoformat(request_json("GET", f"{self.world_url}/clock")["sim_time"])

    def post_world(self, path: str, payload: dict) -> dict:
        return request_json("POST", f"{self.world_url}{path}", payload)

    def read_health(self) -> dict | None:
        try:
            return request_json("GET", f"{self.leader_url}/api/health")
        except (urllib.error.URLError, TimeoutError, ValueError):
            return None


def request_json(method: str, url: str, payload: dict | None = None) -> dict:
    body = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(
        url, data=body, method=method, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        return json.loads(response.read())


class BrokerLook:
    """Subscribes afresh as the observer: what a command topic delivers at once is retained."""

    def __init__(self, host: str, port: int, password_file: Path) -> None:
        self.host = host
        self.port = port
        self.password_file = password_file

    def list_retained_commands(self) -> tuple[str, ...] | None:
        topics = [
            argument
            for command in COMMAND_TOPICS
            for argument in ("-t", f"tempestas/v1/node/+/{command}")
        ]
        try:
            finished = subprocess.run(
                [
                    "mosquitto_sub", "-h", self.host, "-p", str(self.port),
                    "-u", "tempestas-observer", "-P", self.password_file.read_text().strip(),
                    "--retained-only", "-W", RETAINED_LOOK_SECONDS, "-F", "%t", *topics,
                ],
                capture_output=True,
                text=True,
                check=False,
            )  # fmt: skip
        except (FileNotFoundError, OSError):
            return None
        if finished.returncode not in LOOK_EXIT_CODES:
            return None
        return tuple(line for line in finished.stdout.splitlines() if line)


def describe_event_request(event: ScenarioEvent) -> tuple[str, dict]:
    settings = event.settings
    if event.kind == EVENT_HEATED_ZONE_DROPS_TO:
        return "/conditions", {"heated_zones": {settings["zone"]: settings["temp_c"]}}
    requests = {
        EVENT_SENSOR_DROPS_OUT: ("/faults/sensor", {**settings, "fault": FAULT_DROPS_OUT}),
        EVENT_SENSOR_FLATLINES: ("/faults/sensor", {**settings, "fault": FAULT_FLATLINES}),
        EVENT_SENSOR_RECOVERS: ("/faults/sensor", {**settings, "fault": None}),
        EVENT_RELAY_STICKS: ("/faults/relay", {**settings, "is_stuck": True}),
        EVENT_RELAY_FREES: ("/faults/relay", {**settings, "is_stuck": False}),
    }
    return requests[event.kind]


def read_observation(
    minute: float,
    world: dict,
    health: dict | None,
    retained_commands: tuple[str, ...] | None,
) -> Observation:
    running: dict[tuple[str, str], bool] = {}
    for line in world["lines"]:
        key = (line["zone"], line["role"])
        running[key] = running.get(key, False) or bool(line["running"])
    stale_roles = frozenset(health["rules"]["staleRoles"]) if health else None
    return Observation(
        minute=round(minute, 2),
        sim_time=world["sim_time"],
        outdoor_c=world["outdoor_c"],
        co2_ppm=world["air"]["co2_ppm"],
        temps_c={"greenhouse": world["air"]["temp_c"], **world["heated_zones"]},
        running=running,
        stale_roles=stale_roles,
        retained_commands=retained_commands,
    )


class ScenarioRun:
    def __init__(
        self,
        scenario: Scenario,
        environment: EnvironmentClient,
        broker: BrokerLook,
        expected_environment: str,
    ) -> None:
        self.scenario = scenario
        self.environment = environment
        self.broker = broker
        self.expected_environment = expected_environment
        self.judges: list[Judge] = appoint_judges(scenario)
        self.observations: list[Observation] = []
        self.applied_events: list[tuple[ScenarioEvent, float]] = []
        self.timeline_start: datetime | None = None
        self.last_retained_look_minute: float | None = None

    def play(self) -> None:
        self.wait_for_every_node()
        self.set_the_scene()
        while (minute := self.read_minute()) < self.scenario.duration_minutes:
            self.follow_the_weather(minute)
            is_after_event = self.apply_due_events(minute)
            self.observe(minute, is_after_event)
            time.sleep(POLL_SECONDS)
        self.observe(self.read_minute(), is_after_event=True)
        last_observation = self.observations[-1] if self.observations else None
        for judge in self.judges:
            judge.finish(last_observation)

    def wait_for_every_node(self) -> None:
        is_environment_confirmed = False
        deadline = time.monotonic() + SETTLE_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            health = self.environment.read_health()
            if health is not None:
                self.refuse_unless_expected_environment(health)
                is_environment_confirmed = True
                if is_every_node_online(health):
                    return
            time.sleep(SETTLE_POLL_SECONDS)
        if not is_environment_confirmed:
            raise ScenarioError(
                "the leader never answered /api/health, so its environment was never confirmed"
            )
        print("warning: not every node came online; playing the scenario anyway")

    def refuse_unless_expected_environment(self, health: dict) -> None:
        environment = health.get("environment")
        if environment == REAL_ENVIRONMENT or environment != self.expected_environment:
            raise ScenarioError(
                f"the leader says it is {environment!r}, not {self.expected_environment!r}:"
                " a scenario only ever plays against its own virtual environment"
            )

    def set_the_scene(self) -> None:
        conditions = self.scenario.conditions
        self.environment.post_world(
            "/conditions",
            {
                "co2_ppm": conditions.co2_ppm,
                "temp_c": conditions.temp_c,
                "heated_zones": conditions.heated_zones,
            },
        )
        self.timeline_start = self.environment.read_sim_time()
        self.follow_the_weather(0.0)

    def read_minute(self) -> float:
        elapsed = self.environment.read_sim_time() - self.timeline_start
        return elapsed.total_seconds() / SECONDS_PER_MINUTE

    def follow_the_weather(self, minute: float) -> None:
        outdoor_c = self.scenario.calculate_outdoor_c(minute)
        if outdoor_c is not None:
            self.environment.post_world("/weather", {"outdoor_c": round(outdoor_c, 2)})

    def apply_due_events(self, minute: float) -> bool:
        applied_names = {event.name for event, _minute in self.applied_events}
        due_events = [
            event
            for event in self.scenario.events
            if event.at_minutes <= minute and event.name not in applied_names
        ]
        for event in due_events:
            path, payload = describe_event_request(event)
            answer = self.environment.post_world(path, payload)
            self.applied_events.append((event, minute))
            print(f"  {minute:5.1f} min  {event.name}: {event.kind} {json.dumps(answer)}")
        return bool(due_events)

    def observe(self, minute: float, is_after_event: bool) -> None:
        observation = read_observation(
            minute,
            self.environment.read_world(),
            self.environment.read_health(),
            self.look_for_retained_commands(minute, is_after_event),
        )
        self.observations.append(observation)
        for judge in self.judges:
            judge.observe(observation)

    def look_for_retained_commands(
        self, minute: float, is_after_event: bool
    ) -> tuple[str, ...] | None:
        is_due = (
            self.last_retained_look_minute is None
            or minute - self.last_retained_look_minute >= RETAINED_LOOK_EVERY_MINUTES
        )
        if not (is_due or is_after_event):
            return None
        self.last_retained_look_minute = minute
        return self.broker.list_retained_commands()


def is_every_node_online(health: dict) -> bool:
    nodes = health["nodes"]
    return nodes["total"] > 0 and nodes["online"] == nodes["total"]


def print_verdicts(scenario: Scenario, judges: list[Judge]) -> None:
    print(f"\n{scenario.name}: {scenario.description}")
    for judge in judges:
        verdict = judge.verdict
        at = f" at {verdict.minute:.1f} min" if verdict.minute is not None else ""
        print(f"  {verdict.status.upper():7} {judge.expectation.description}{at}: {verdict.detail}")


def write_run_record(out_dir: Path, run: ScenarioRun) -> None:
    record = {
        "scenario": run.scenario.name,
        "verdicts": [
            {"description": judge.expectation.description, **asdict(judge.verdict)}
            for judge in run.judges
        ],
        "events": [
            {"name": event.name, "kind": event.kind, "minute": minute}
            for event, minute in run.applied_events
        ],
        "observations": [
            {**asdict(observation), "running": describe_running(observation)}
            for observation in run.observations
        ],
    }
    (out_dir / "run.json").write_text(json.dumps(record, indent=2, default=list))


def describe_running(observation: Observation) -> dict[str, bool]:
    return {
        f"{zone}/{role}": is_running for (zone, role), is_running in observation.running.items()
    }


def parse_arguments(arguments: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="tempestas-scenario", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    start = commands.add_parser("start", help="print the scenario's start, for up.sh's START")
    start.add_argument("scenario", type=Path)
    play = commands.add_parser("run", help="play the scenario against a running environment")
    play.add_argument("scenario", type=Path)
    play.add_argument("--environment", required=True, help="the virtual environment's name")
    play.add_argument("--world-url", required=True)
    play.add_argument("--leader-url", required=True)
    play.add_argument("--broker-host", default="127.0.0.1")
    play.add_argument("--broker-port", type=int, required=True)
    play.add_argument("--observer-password-file", type=Path, required=True)
    play.add_argument("--out", type=Path, required=True, help="the directory the report goes in")
    return parser.parse_args(arguments)


def run_scenario(arguments: argparse.Namespace, scenario: Scenario) -> int:
    arguments.out.mkdir(parents=True, exist_ok=True)
    run = ScenarioRun(
        scenario,
        EnvironmentClient(arguments.world_url, arguments.leader_url),
        BrokerLook(arguments.broker_host, arguments.broker_port, arguments.observer_password_file),
        arguments.environment,
    )
    print(f"playing {scenario.name} for {scenario.duration_minutes:g} sim minutes")
    run.play()
    print_verdicts(scenario, run.judges)
    write_run_record(arguments.out, run)
    report = write_report(arguments.out, scenario, run.observations, run.applied_events, run.judges)
    print(f"\nreport: {report}")
    return EXIT_FAILED if has_any_failed(run.judges) else EXIT_PASSED


def main(arguments: list[str] | None = None) -> int:
    parsed = parse_arguments(arguments)
    try:
        scenario = load_scenario(parsed.scenario)
        if parsed.command == "start":
            print(scenario.start.isoformat())
            return EXIT_PASSED
        return run_scenario(parsed, scenario)
    except ScenarioError as error:
        print(f"scenario refused: {error}", file=sys.stderr)
        return EXIT_REFUSED
    except (urllib.error.URLError, TimeoutError) as error:
        print(f"scenario refused: {describe_world_error(parsed.world_url, error)}", file=sys.stderr)
        return EXIT_REFUSED


def describe_world_error(world_url: str, error: Exception) -> str:
    if isinstance(error, urllib.error.HTTPError):
        body = error.read().decode(errors="replace").strip()
        return f"the world at {world_url} refused with {error.code}: {body}"
    return f"the world at {world_url} did not answer: {error}"


if __name__ == "__main__":
    raise SystemExit(main())
