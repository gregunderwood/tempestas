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
import urllib.parse
import urllib.request
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .environment_plan import plan_environment
from .environment_processes import EnvironmentProcesses
from .expectations import (
    FOLLOWER,
    LEADER,
    PIN_KNOWN,
    PIN_OFF,
    PIN_ON,
    PIN_UNKNOWN,
    Judge,
    NodeSighting,
    Observation,
    RulesSighting,
    appoint_judges,
    has_any_failed,
)
from .heated_zones import load_heated_zones
from .scenario import (
    EVENT_BROKER_RESTARTS,
    EVENT_HEATED_ZONE_DROPS_TO,
    EVENT_NODE_GOES_OFFLINE,
    EVENT_NODE_RETURNS,
    EVENT_RELAY_FREES,
    EVENT_RELAY_STICKS,
    EVENT_SENSOR_DROPS_OUT,
    EVENT_SENSOR_FLATLINES,
    EVENT_SENSOR_RECOVERS,
    EVENT_TEMPLATE_APPLIED,
    Scenario,
    ScenarioError,
    ScenarioEvent,
    list_named_nodes,
    load_scenario,
    name_nodes_by_slug,
)
from .scenario_report import write_report
from .sensor_faults import FAULT_DROPS_OUT, FAULT_FLATLINES
from .site_nodes import SiteNodes, resolve_named_nodes
from .site_snapshot import SnapshotError, read_site_snapshot
from .world import Model

REAL_ENVIRONMENT = "production"
POLL_SECONDS = 5.0
REQUEST_TIMEOUT_SECONDS = 5.0
# An apply waits out a rules cycle, then up to two command timeouts.
APPLY_TEMPLATE_TIMEOUT_SECONDS = 30.0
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
TRANSITIONS_LIMIT = 10_000
SIM_ROOT = Path(__file__).resolve().parents[2]
GREENHOUSE_MODEL = SIM_ROOT / "greenhouse-model.json"
HEATED_ZONES_MODEL = SIM_ROOT / "heated-zones-model.json"
NEEDS_RUN_DIR = "node and broker events need the environment's --run-dir"
UNANSWERED_ERRORS = (urllib.error.URLError, TimeoutError, ValueError, KeyError, TypeError)


class EnvironmentClient:
    def __init__(self, world_url: str, leader_url: str, follower_url: str | None = None) -> None:
        self.world_url = world_url.rstrip("/")
        self.leader_url = leader_url.rstrip("/")
        self.server_urls = {LEADER: self.leader_url}
        if follower_url:
            self.server_urls[FOLLOWER] = follower_url.rstrip("/")

    def read_world(self) -> dict:
        return request_json("GET", f"{self.world_url}/world")

    def read_sim_time(self) -> datetime:
        return datetime.fromisoformat(request_json("GET", f"{self.world_url}/clock")["sim_time"])

    def post_world(self, path: str, payload: dict) -> dict:
        return request_json("POST", f"{self.world_url}{path}", payload)

    def read_health(self) -> dict | None:
        try:
            return request_json("GET", f"{self.leader_url}/api/health")
        except UNANSWERED_ERRORS:
            return None

    def read_nodes_by_server(self) -> dict[str, dict[str, NodeSighting]]:
        nodes_by_server = {}
        for server, url in self.server_urls.items():
            try:
                nodes = request_json("GET", f"{url}/api/nodes")
                nodes_by_server[server] = read_node_sightings(nodes)
            except UNANSWERED_ERRORS:
                continue
        return nodes_by_server

    def read_pin_states(self, since: datetime) -> dict[str, dict[int, str]] | None:
        query = urllib.parse.urlencode({"from": since.isoformat(), "limit": TRANSITIONS_LIMIT})
        try:
            transitions = request_json("GET", f"{self.leader_url}/api/devices/transitions?{query}")
        except UNANSWERED_ERRORS:
            return None
        return read_latest_pin_states(transitions)

    def apply_template(self, zone_slug: str, template: str) -> dict:
        zones = request_json("GET", f"{self.leader_url}/api/zones")
        zone_id = next((zone["id"] for zone in zones if zone["slug"] == zone_slug), None)
        if zone_id is None:
            raise ScenarioError(f"the leader has no zone {zone_slug!r}")
        try:
            return request_json(
                "POST",
                f"{self.leader_url}/api/zones/{zone_id}/template",
                {"template": template},
                timeout_seconds=APPLY_TEMPLATE_TIMEOUT_SECONDS,
            )
        except urllib.error.HTTPError as error:
            body = error.read().decode(errors="replace").strip()
            raise ScenarioError(
                f"the leader refused {template!r} on {zone_slug} with {error.code}: {body}"
            ) from error

    def read_rules_evaluation(self) -> RulesSighting | None:
        try:
            cycle = request_json("GET", f"{self.leader_url}/api/rules/latest-cycle")["cycle"]
            return read_rules_sighting(cycle)
        except UNANSWERED_ERRORS:
            return None


def read_node_sightings(nodes: list[dict]) -> dict[str, NodeSighting]:
    return {
        node["slug"]: NodeSighting(bool(node["online"]), node.get("latestReadingAt"))
        for node in nodes
    }


def read_latest_pin_states(transitions: list[dict]) -> dict[str, dict[int, str]]:
    """Oldest first from the leader, so the last row per pin is its current word."""
    pin_states: dict[str, dict[int, str]] = {}
    for transition in transitions:
        pin_states.setdefault(transition["nodeId"], {})[int(transition["pin"])] = (
            describe_pin_state(transition)
        )
    return pin_states


def describe_pin_state(transition: dict) -> str:
    if not transition["known"]:
        return PIN_UNKNOWN
    if transition.get("energised") is None:
        return PIN_KNOWN
    return PIN_ON if transition["energised"] else PIN_OFF


def read_rules_sighting(cycle: dict | None) -> RulesSighting | None:
    if not cycle or not cycle["evaluations"]:
        return None
    evaluation = cycle["evaluations"][0]
    return RulesSighting(
        evaluated_at=evaluation["evaluatedAt"],
        minutes_since_midnight_local=int(evaluation["minutesSinceMidnightLocal"]),
        timezone=evaluation["timezone"],
    )


def request_json(
    method: str,
    url: str,
    payload: dict | None = None,
    timeout_seconds: float = REQUEST_TIMEOUT_SECONDS,
) -> dict:
    body = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(
        url, data=body, method=method, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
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
    *,
    nodes_by_server: dict[str, dict[str, NodeSighting]] | None = None,
    pin_states: dict[str, dict[int, str]] | None = None,
    rules_evaluation: RulesSighting | None = None,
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
        nodes_by_server=nodes_by_server or {},
        pin_states=pin_states,
        rules_evaluation=rules_evaluation,
        problems=tuple(health.get("problems", ())) if health else None,
    )


class ScenarioRun:
    def __init__(
        self,
        scenario: Scenario,
        environment: EnvironmentClient,
        broker: BrokerLook,
        expected_environment: str,
        processes: EnvironmentProcesses | None = None,
    ) -> None:
        self.scenario = scenario
        self.environment = environment
        self.broker = broker
        self.expected_environment = expected_environment
        self.processes = processes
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
            answer = self.apply_event(event)
            self.applied_events.append((event, minute))
            print(f"  {minute:5.1f} min  {event.name}: {event.kind} {json.dumps(answer)}")
        return bool(due_events)

    def apply_event(self, event: ScenarioEvent) -> dict:
        if event.is_process_event:
            return self.apply_process_event(event)
        if event.kind == EVENT_TEMPLATE_APPLIED:
            return self.apply_template_event(event)
        return self.environment.post_world(*describe_event_request(event))

    def apply_process_event(self, event: ScenarioEvent) -> dict:
        if self.processes is None:
            raise ScenarioError(NEEDS_RUN_DIR)
        self.confirm_own_environment_before(event)
        settings = event.settings
        if event.kind == EVENT_NODE_GOES_OFFLINE:
            return {"stopped": self.processes.stop_node(settings["node"], settings["how"])}
        if event.kind == EVENT_NODE_RETURNS:
            return {"started": self.processes.start_node(settings["node"])}
        if event.kind == EVENT_BROKER_RESTARTS:
            return {"restarted": self.processes.restart_broker()}
        raise ScenarioError(f"no process event {event.kind!r}")

    def apply_template_event(self, event: ScenarioEvent) -> dict:
        self.confirm_own_environment_before(event)
        settings = event.settings
        applied = self.environment.apply_template(settings["zone"], settings["template"])
        return {device["deviceName"]: device["outcome"] for device in applied["droppedDevices"]}

    def confirm_own_environment_before(self, event: ScenarioEvent) -> None:
        health = self.environment.read_health()
        if health is None:
            raise ScenarioError(
                f"the leader did not answer before {event.name!r}, so its environment is unknown"
            )
        self.refuse_unless_expected_environment(health)

    def observe(self, minute: float, is_after_event: bool) -> None:
        observation = read_observation(
            minute,
            self.environment.read_world(),
            self.environment.read_health(),
            self.look_for_retained_commands(minute, is_after_event),
            nodes_by_server=self.environment.read_nodes_by_server(),
            pin_states=self.environment.read_pin_states(self.timeline_start),
            rules_evaluation=self.environment.read_rules_evaluation(),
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
    check = commands.add_parser("check", help="refuse a scenario that cannot play on this site")
    check.add_argument("scenario", type=Path)
    check.add_argument("--site", type=Path, required=True, help="the site snapshot it will play on")
    play = commands.add_parser("run", help="play the scenario against a running environment")
    play.add_argument("scenario", type=Path)
    play.add_argument("--environment", required=True, help="the virtual environment's name")
    play.add_argument("--world-url", required=True)
    play.add_argument("--leader-url", required=True)
    play.add_argument("--follower-url")
    play.add_argument(
        "--run-dir", type=Path, help="run/<name>/, whose processes node and broker events act on"
    )
    play.add_argument("--start-agent", type=Path, help="tools/sandbox/start-agent.sh")
    play.add_argument("--broker-host", default="127.0.0.1")
    play.add_argument("--broker-port", type=int, required=True)
    play.add_argument("--observer-password-file", type=Path, required=True)
    play.add_argument("--out", type=Path, required=True, help="the directory the report goes in")
    return parser.parse_args(arguments)


def check_scenario(arguments: argparse.Namespace, scenario: Scenario) -> int:
    try:
        plan = plan_environment(
            read_site_snapshot(arguments.site),
            Model.load(GREENHOUSE_MODEL),
            load_heated_zones(HEATED_ZONES_MODEL),
        )
    except SnapshotError as error:
        raise ScenarioError(f"cannot read the site {arguments.site}: {error}") from error
    slugs = resolve_named_nodes(scenario, SiteNodes.from_plan(plan))
    name_nodes_by_slug(scenario, slugs)
    named = ", ".join(f"{selector} is {slug}" for selector, slug in slugs.items())
    print(f"{scenario.name} can play on this site{': ' + named if named else ''}")
    return EXIT_PASSED


def find_own_processes(arguments: argparse.Namespace) -> EnvironmentProcesses | None:
    if arguments.run_dir is None:
        return None
    if arguments.run_dir.resolve().name != arguments.environment:
        raise ScenarioError(
            f"{arguments.run_dir} is not the run directory of {arguments.environment}"
        )
    if arguments.start_agent is None:
        raise ScenarioError("--run-dir needs --start-agent, to bring a node back")
    return EnvironmentProcesses(arguments.run_dir, arguments.start_agent, arguments.broker_port)


def name_nodes_on_this_site(
    scenario: Scenario,
    environment: EnvironmentClient,
    processes: EnvironmentProcesses | None,
) -> Scenario:
    if not list_named_nodes(scenario):
        return scenario
    world = environment.read_world()
    node_ids = (
        processes.list_node_ids()
        if processes
        else sorted({line["node_id"] for line in world["lines"]})
    )
    site = SiteNodes.from_world(node_ids, world)
    return name_nodes_by_slug(scenario, resolve_named_nodes(scenario, site))


def run_scenario(arguments: argparse.Namespace, scenario: Scenario) -> int:
    arguments.out.mkdir(parents=True, exist_ok=True)
    environment = EnvironmentClient(
        arguments.world_url, arguments.leader_url, arguments.follower_url
    )
    processes = find_own_processes(arguments)
    if any(event.is_process_event for event in scenario.events) and processes is None:
        raise ScenarioError(NEEDS_RUN_DIR)
    run = ScenarioRun(
        name_nodes_on_this_site(scenario, environment, processes),
        environment,
        BrokerLook(arguments.broker_host, arguments.broker_port, arguments.observer_password_file),
        arguments.environment,
        processes,
    )
    print(f"playing {scenario.name} for {scenario.duration_minutes:g} sim minutes")
    run.play()
    print_verdicts(run.scenario, run.judges)
    write_run_record(arguments.out, run)
    report = write_report(
        arguments.out, run.scenario, run.observations, run.applied_events, run.judges
    )
    print(f"\nreport: {report}")
    return EXIT_FAILED if has_any_failed(run.judges) else EXIT_PASSED


def main(arguments: list[str] | None = None) -> int:
    parsed = parse_arguments(arguments)
    try:
        scenario = load_scenario(parsed.scenario)
        if parsed.command == "start":
            print(scenario.start.isoformat())
            return EXIT_PASSED
        if parsed.command == "check":
            return check_scenario(parsed, scenario)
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
