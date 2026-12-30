"""Scenario files, the expectations judged as one runs, and the report it leaves."""

from __future__ import annotations

import io
import subprocess
import urllib.error
from dataclasses import replace
from datetime import datetime, timedelta
from email.message import Message
from pathlib import Path

import pytest

from tempestas_sim import scenario_runner
from tempestas_sim.environment_plan import plan_environment
from tempestas_sim.expectations import (
    LEADER,
    STATUS_FAILED,
    STATUS_PASSED,
    STATUS_SKIPPED,
    NodeSighting,
    Observation,
    RulesSighting,
    appoint_judges,
)
from tempestas_sim.heated_zones import load_heated_zones
from tempestas_sim.scenario import (
    EXPECT_NO_RELAY_CHANGES,
    LOCAL_TZ,
    Scenario,
    ScenarioError,
    load_scenario,
    name_nodes_by_slug,
    read_scenario,
)
from tempestas_sim.scenario_report import write_report
from tempestas_sim.scenario_runner import (
    EXIT_FAILED,
    EXIT_PASSED,
    EXIT_REFUSED,
    GREENHOUSE_MODEL,
    HEATED_ZONES_MODEL,
    POLL_SECONDS,
    SECONDS_PER_MINUTE,
    BrokerLook,
    ScenarioRun,
    describe_event_request,
    read_latest_pin_states,
    read_observation,
)
from tempestas_sim.site_nodes import SiteNodes
from tempestas_sim.site_snapshot import read_site_snapshot
from tempestas_sim.world import Model, World

SCENARIOS_DIR = Path(__file__).resolve().parents[3] / "tools" / "sandbox" / "scenarios"
BURNER = ("greenhouse", "co2_generator")
HEATER = ("pumphouse", "heater")


def build_scenario(**overrides) -> dict:
    return {
        "start": "2026-11-24T11:00",
        "duration_minutes": 10,
        "events": [
            {"name": "co2-drops-out", "kind": "sensor-drops-out", "at_minutes": 4,
             "sensors": "zone:greenhouse"},
        ],
        "expectations": [
            {"kind": "holds", "description": "the burner holds", "after": "co2-drops-out",
             "zone": "greenhouse", "role": "co2_generator"},
        ],
        **overrides,
    }  # fmt: skip


def observe(
    minute: float,
    *,
    is_burner_running: bool = False,
    pumphouse_c: float = 5.0,
    stale_roles: frozenset[str] | None = frozenset(),
    retained_commands: tuple[str, ...] | None = None,
) -> Observation:
    return Observation(
        minute=minute,
        sim_time="2026-11-24T11:00:00-08:00",
        outdoor_c=-20.0,
        co2_ppm=900.0,
        temps_c={"greenhouse": 20.0, "pumphouse": pumphouse_c, "crawlspace": -10.0},
        running={BURNER: is_burner_running, HEATER: False},
        stale_roles=stale_roles,
        retained_commands=retained_commands,
    )


@pytest.mark.parametrize("path", sorted(SCENARIOS_DIR.glob("*.toml")), ids=lambda path: path.stem)
def test_every_committed_scenario_loads(path: Path) -> None:
    scenario = load_scenario(path)
    assert scenario.expectations, "a scenario that expects nothing proves nothing"


def test_a_naive_start_is_vancouver_time() -> None:
    scenario = read_scenario("stale", build_scenario())
    assert scenario.start == datetime(2026, 11, 24, 11, 0, tzinfo=LOCAL_TZ)


def test_weather_is_a_straight_line_between_points_and_flat_beyond_them() -> None:
    scenario = read_scenario(
        "cold",
        build_scenario(
            weather=[{"at_minutes": 1, "outdoor_c": -5}, {"at_minutes": 3, "outdoor_c": -25}]
        ),
    )
    assert scenario.calculate_outdoor_c(0) == -5
    assert scenario.calculate_outdoor_c(2) == -15
    assert scenario.calculate_outdoor_c(9) == -25


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"events": [{"name": "melt", "kind": "melts", "at_minutes": 1}]}, "no event kind"),
        ({"expectations": [{"kind": "holds", "description": "x", "zone": "greenhouse"}]}, "role"),
        ({"expectations": [{"kind": "holds", "description": "x", "zone": "greenhouse",
                            "role": "heater", "after": "nothing"}]}, "do not exist"),
        ({"duration_minutes": 3}, "never happen"),
        ({"duration_minutes": 0}, "positive"),
    ],
)  # fmt: skip
def test_an_inconsistent_scenario_is_refused_before_anything_runs(
    overrides: dict, message: str
) -> None:
    with pytest.raises(ScenarioError, match=message):
        read_scenario("broken", build_scenario(**overrides))


def test_holds_passes_when_the_burner_keeps_its_state_after_the_sensor_drops() -> None:
    [judge] = appoint_judges(read_scenario("stale", build_scenario()))
    for minute in (3, 4, 6, 9):
        judge.observe(observe(minute, is_burner_running=True))
    judge.finish(observe(9, is_burner_running=True))
    assert judge.verdict.status == STATUS_PASSED


def test_holds_fails_where_a_broken_hold_switches_the_burner_off() -> None:
    [judge] = appoint_judges(read_scenario("stale", build_scenario()))
    judge.observe(observe(3, is_burner_running=True))
    judge.observe(observe(4, is_burner_running=True))
    judge.observe(observe(6.5, is_burner_running=False))
    assert judge.verdict.status == STATUS_FAILED
    assert judge.verdict.minute == 6.5
    assert "switched off" in judge.verdict.detail


def judge_one(expectation: dict, observations: list[Observation]):
    scenario = read_scenario("one", build_scenario(expectations=[expectation]))
    [judge] = appoint_judges(scenario)
    for observation in observations:
        judge.observe(observation)
    judge.finish(observations[-1])
    return judge.verdict


STALE_WITHIN = {
    "kind": "stale-reported-within", "description": "stale", "after": "co2-drops-out",
    "role": "co2_generator", "within_minutes": 3,
}  # fmt: skip


def test_stale_reported_within_passes_when_the_leader_says_so_in_time() -> None:
    verdict = judge_one(
        STALE_WITHIN,
        [observe(4), observe(5), observe(6, stale_roles=frozenset({"co2_generator"}))],
    )
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 6)


def test_stale_reported_within_fails_once_the_window_closes() -> None:
    verdict = judge_one(STALE_WITHIN, [observe(4), observe(6), observe(7.5)])
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 7.5)


def test_a_leader_that_did_not_answer_never_counts_as_reporting_stale() -> None:
    verdict = judge_one(STALE_WITHIN, [observe(4, stale_roles=None), observe(5, stale_roles=None)])
    assert verdict.status == STATUS_FAILED


def test_running_within_waits_for_its_window_to_open() -> None:
    expectation = {
        "kind": "running-within", "description": "on", "after": "co2-drops-out",
        "zone": "greenhouse", "role": "co2_generator", "within_minutes": 2,
    }  # fmt: skip
    verdict = judge_one(expectation, [observe(1, is_burner_running=True), observe(4), observe(7)])
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 7)


def test_running_within_fails_when_first_seen_after_its_window_closed() -> None:
    expectation = {
        "kind": "running-within", "description": "on", "after": "co2-drops-out",
        "zone": "greenhouse", "role": "co2_generator", "within_minutes": 2,
    }  # fmt: skip
    verdict = judge_one(expectation, [observe(4), observe(7, is_burner_running=True)])
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 7)


OFF_WITHIN = {
    "kind": "off-within", "description": "off", "zone": "greenhouse", "role": "co2_generator",
    "within_minutes": 2,
}  # fmt: skip


def test_off_within_passes_once_the_role_is_seen_off() -> None:
    verdict = judge_one(OFF_WITHIN, [observe(0, is_burner_running=True), observe(1.5)])
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 1.5)


def test_off_within_never_counts_a_role_that_is_not_wired_as_off() -> None:
    verdict = judge_one({**OFF_WITHIN, "zone": "crawlspace", "role": "heater"}, [observe(0)])
    assert verdict.status == STATUS_FAILED


def test_a_heated_zone_drop_sets_that_zone_through_the_world_conditions() -> None:
    scenario = read_scenario(
        "chill",
        build_scenario(
            events=[{"name": "chill", "kind": "heated-zone-drops-to", "at_minutes": 2,
                     "zone": "pumphouse", "temp_c": 1.9}],
            expectations=[OFF_WITHIN],
        ),
    )  # fmt: skip
    assert describe_event_request(scenario.events[0]) == (
        "/conditions",
        {"heated_zones": {"pumphouse": 1.9}},
    )


NEVER_BELOW = {
    "kind": "never-below", "description": "above freezing",
    "floors_c": {"pumphouse": 1.8, "crawlspace": 1.8},
}  # fmt: skip


def test_never_below_checks_only_zones_with_heat_wired() -> None:
    verdict = judge_one(NEVER_BELOW, [observe(0, pumphouse_c=2.1), observe(5, pumphouse_c=1.95)])
    assert verdict.status == STATUS_PASSED, "the crawlspace has no line, so its -10 C is not judged"
    assert "pumphouse 1.95" in verdict.detail


def test_never_below_fails_at_the_first_reading_under_the_floor() -> None:
    verdict = judge_one(NEVER_BELOW, [observe(0, pumphouse_c=2.0), observe(3, pumphouse_c=1.7)])
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 3)


def test_never_below_is_skipped_on_a_site_with_none_of_its_zones() -> None:
    verdict = judge_one({**NEVER_BELOW, "floors_c": {"crawlspace": 1.8}}, [observe(0), observe(5)])
    assert verdict.status == STATUS_SKIPPED


NO_RETAINED = {"kind": "no-retained-command", "description": "none retained"}


def test_a_retained_command_fails_the_scenario() -> None:
    verdict = judge_one(
        NO_RETAINED,
        [observe(0, retained_commands=()), observe(2, retained_commands=("x/gpio/set",))],
    )
    assert verdict.status == STATUS_FAILED
    assert "x/gpio/set" in verdict.detail


def test_a_broker_never_looked_at_is_a_failure_not_a_pass() -> None:
    verdict = judge_one(NO_RETAINED, [observe(0), observe(2)])
    assert verdict.status == STATUS_FAILED


def look_with_mosquitto_exiting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, exit_code: int, stdout: str
) -> tuple[str, ...] | None:
    def finish(command: list[str], **_options) -> subprocess.CompletedProcess:
        return subprocess.CompletedProcess(command, exit_code, stdout=stdout, stderr="")

    monkeypatch.setattr(scenario_runner.subprocess, "run", finish)
    password_file = tmp_path / "password"
    password_file.write_text("observer-password")
    return BrokerLook("127.0.0.1", 1, password_file).list_retained_commands()


@pytest.mark.parametrize("exit_code", [0, 27])
def test_a_look_that_ends_cleanly_or_times_out_counts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, exit_code: int
) -> None:
    assert look_with_mosquitto_exiting(monkeypatch, tmp_path, exit_code, "") == ()


@pytest.mark.parametrize("exit_code", [1, 5, 14])
def test_a_look_the_broker_refused_is_no_look_at_all(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, exit_code: int
) -> None:
    assert look_with_mosquitto_exiting(monkeypatch, tmp_path, exit_code, "") is None


WORLD = {
    "sim_time": "2026-11-24T11:00:00-08:00",
    "outdoor_c": 8.0,
    "air": {"co2_ppm": 900.0, "temp_c": 20.0},
    "heated_zones": {"pumphouse": 4.0},
    "lines": [
        {"zone": "greenhouse", "role": "co2_generator", "running": False},
        {"zone": "greenhouse", "role": "co2_generator", "running": True},
        {"zone": "pumphouse", "role": "heater", "running": False},
    ],
}


def test_an_observation_counts_a_role_running_when_any_of_its_lines_runs() -> None:
    observation = read_observation(1.0, WORLD, {"rules": {"staleRoles": ["heater"]}}, None)
    assert observation.running == {BURNER: True, HEATER: False}
    assert observation.temps_c == {"greenhouse": 20.0, "pumphouse": 4.0}
    assert observation.stale_roles == frozenset({"heater"})


class FakeEnvironment:
    """A world whose clock moves on two minutes each time it is read, and a leader that answers."""

    def __init__(self, environment: str = "scenario-test") -> None:
        self.now = datetime(2026, 11, 24, 11, 0, tzinfo=LOCAL_TZ)
        self.posts: list[tuple[str, dict]] = []
        self.environment = environment
        self.is_burner_running = True

    def read_sim_time(self) -> datetime:
        self.now += timedelta(minutes=2)
        return self.now

    def post_world(self, path: str, payload: dict) -> dict:
        self.posts.append((path, payload))
        if path == "/faults/sensor":
            self.is_burner_running = False
        return {}

    def read_world(self) -> dict:
        lines = [{"zone": "greenhouse", "role": "co2_generator", "running": self.is_burner_running}]
        return {**WORLD, "lines": lines}

    def read_health(self) -> dict:
        return {
            "environment": self.environment,
            "nodes": {"total": 3, "online": 3},
            "rules": {"staleRoles": []},
            "problems": [],
        }

    def read_nodes_by_server(self) -> dict:
        return {}

    def read_pin_states(self, _since: datetime) -> None:
        return None

    def read_rules_evaluation(self) -> None:
        return None


class FakeBroker:
    def list_retained_commands(self) -> tuple[str, ...]:
        return ()


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scenario_runner.time, "sleep", lambda _seconds: None)


def test_a_run_applies_its_events_and_catches_a_burner_switched_off(tmp_path: Path) -> None:
    environment = FakeEnvironment()
    scenario = read_scenario("stale", build_scenario())
    run = ScenarioRun(scenario, environment, FakeBroker(), "scenario-test")

    run.play()

    assert ("/faults/sensor", {"sensors": "zone:greenhouse", "fault": "drops-out"}) in (
        environment.posts
    )
    assert run.judges[0].verdict.status == STATUS_FAILED


def test_a_run_refuses_a_leader_that_names_another_environment() -> None:
    scenario = read_scenario("stale", build_scenario())
    run = ScenarioRun(scenario, FakeEnvironment("production"), FakeBroker(), "scenario-test")
    with pytest.raises(ScenarioError, match="only ever plays against its own"):
        run.play()


class SilentLeader(FakeEnvironment):
    def read_health(self) -> None:
        return None


def test_a_run_refuses_a_leader_that_never_confirms_its_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(scenario_runner, "SETTLE_TIMEOUT_SECONDS", 0.0)
    scenario = read_scenario("stale", build_scenario())
    run = ScenarioRun(scenario, SilentLeader(), FakeBroker(), "scenario-test")
    with pytest.raises(ScenarioError, match="never confirmed"):
        run.play()


class UnreachableWorld(FakeEnvironment):
    def read_sim_time(self) -> datetime:
        raise urllib.error.URLError("connection refused")


def run_main_against(tmp_path: Path, scenario_path: Path) -> int:
    return scenario_runner.main(
        [
            "run", str(scenario_path), "--environment", "scenario-test",
            "--world-url", "http://world", "--leader-url", "http://leader",
            "--broker-port", "1", "--observer-password-file", str(tmp_path / "password"),
            "--out", str(tmp_path),
        ]
    )  # fmt: skip


def test_an_unreachable_world_is_refused_not_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(scenario_runner, "EnvironmentClient", lambda *_urls: UnreachableWorld())
    monkeypatch.setattr(scenario_runner, "BrokerLook", lambda *_settings: FakeBroker())
    assert run_main_against(tmp_path, SCENARIOS_DIR / "stale-co2.toml") == EXIT_REFUSED
    assert "did not answer" in capsys.readouterr().err


def test_a_run_writes_a_report_marking_each_event_and_verdict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(scenario_runner, "EnvironmentClient", lambda *_urls: FakeEnvironment())
    monkeypatch.setattr(scenario_runner, "BrokerLook", lambda *_settings: FakeBroker())
    exit_code = run_main_against(tmp_path, SCENARIOS_DIR / "stale-co2.toml")

    assert exit_code == EXIT_FAILED, "the fake leader never calls the sensor stale"
    report = (tmp_path / "report.html").read_text()
    assert "co2-drops-out" in report
    assert 'class="verdict failed"' in report
    assert (tmp_path / "run.json").exists()


def test_the_start_command_prints_what_up_sh_takes_as_start(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert scenario_runner.main(["start", str(SCENARIOS_DIR / "cold-snap.toml")]) == EXIT_PASSED
    assert capsys.readouterr().out.startswith("2026-11-24T02:00:00")


class RefusingWorld(FakeEnvironment):
    def read_sim_time(self) -> datetime:
        raise urllib.error.HTTPError(
            "http://world/clock", 400, "Bad Request", Message(), io.BytesIO(b"no zone named attic")
        )


def test_a_world_that_refuses_is_reported_with_its_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(scenario_runner, "EnvironmentClient", lambda *_urls: RefusingWorld())
    monkeypatch.setattr(scenario_runner, "BrokerLook", lambda *_settings: FakeBroker())
    assert run_main_against(tmp_path, SCENARIOS_DIR / "stale-co2.toml") == EXIT_REFUSED
    assert "refused with 400: no zone named attic" in capsys.readouterr().err


SAMPLE_SITE = SCENARIOS_DIR.parent / "sample-site.jsonl.gz"
BURNER_NODE = "greenhouse/co2_generator"


def build_node_events(*events: tuple[str, str, float, dict]) -> list[dict]:
    return [
        {"name": name, "kind": kind, "at_minutes": at_minutes, **settings}
        for name, kind, at_minutes, settings in events
    ]


GOES_CLEANLY = ("node-goes", "node-goes-offline", 2, {"node": BURNER_NODE, "how": "clean"})
RETURNS = ("node-returns", "node-returns", 5, {"node": BURNER_NODE})


@pytest.mark.parametrize(
    ("events", "message"),
    [
        (build_node_events(("node-goes", "node-goes-offline", 2, {"node": "north-pi"})), "'how'"),
        (build_node_events(("node-goes", "node-goes-offline", 2,
                            {"node": "north-pi", "how": "unplugged"})), "clean"),
        (build_node_events(("node-goes", "node-goes-offline", 2,
                            {"node": "North Pi", "how": "clean"})), "slug or <zone>/<role>"),
    ],
)  # fmt: skip
def test_a_broken_node_event_is_refused_before_anything_runs(events: list[dict], message: str):
    with pytest.raises(ScenarioError, match=message):
        read_scenario("broken", build_scenario(events=events, expectations=[NO_RETAINED]))


def test_a_node_returns_only_after_it_went() -> None:
    scenario = read_scenario(
        "lost",
        build_scenario(events=build_node_events(GOES_CLEANLY, RETURNS), expectations=[NO_RETAINED]),
    )
    assert [event.is_process_event for event in scenario.events] == [True, True]


SAMPLE_SITE_SLUGS = {BURNER_NODE: "north-pi", "north-pi": "north-pi", "south-pi": "south-pi"}


def name_node_events_by_slug(*events: tuple[str, str, float, dict]):
    scenario = read_scenario(
        "lost", build_scenario(events=build_node_events(*events), expectations=[NO_RETAINED])
    )
    return name_nodes_by_slug(scenario, SAMPLE_SITE_SLUGS)


@pytest.mark.parametrize(
    ("events", "message"),
    [
        ((RETURNS,), "which no earlier event took offline"),
        ((GOES_CLEANLY, ("again", "node-goes-offline", 3,
                         {"node": BURNER_NODE, "how": "last-will"})), "while it is"),
        ((GOES_CLEANLY, ("again", "node-goes-offline", 3,
                         {"node": "north-pi", "how": "last-will"})), "while it is"),
        ((GOES_CLEANLY, ("node-returns", "node-returns", 5, {"node": "south-pi"})),
         "which no earlier event took offline"),
    ],
)  # fmt: skip
def test_departures_and_returns_are_matched_by_the_node_each_name_resolves_to(
    events: tuple, message: str
) -> None:
    with pytest.raises(ScenarioError, match=message):
        name_node_events_by_slug(*events)


def test_a_node_taken_by_its_role_may_come_back_by_its_slug() -> None:
    scenario = name_node_events_by_slug(
        GOES_CLEANLY, ("node-returns", "node-returns", 5, {"node": "north-pi"})
    )
    assert [event.settings["node"] for event in scenario.events] == ["north-pi", "north-pi"]


def write_scenario_file(tmp_path: Path, node: str) -> Path:
    path = tmp_path / "lost.toml"
    path.write_text(
        'start = "2026-11-24T11:00"\nduration_minutes = 8\n'
        f'[[events]]\nname = "node-goes"\nkind = "node-goes-offline"\nat_minutes = 2\n'
        f'node = "{node}"\nhow = "clean"\n'
        '[[expectations]]\nkind = "no-retained-command"\ndescription = "none"\n'
    )
    return path


def test_the_check_command_names_the_node_a_role_resolves_to_on_this_site(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = write_scenario_file(tmp_path, BURNER_NODE)
    assert scenario_runner.main(["check", str(path), "--site", str(SAMPLE_SITE)]) == EXIT_PASSED
    assert "greenhouse/co2_generator is north-pi" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("node", "message"),
    [("attic-pi", "no node 'attic-pi'"), ("crawlspace/heater", "has no node wiring it")],
)
def test_the_check_command_refuses_a_node_the_site_does_not_have(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], node: str, message: str
) -> None:
    path = write_scenario_file(tmp_path, node)
    assert scenario_runner.main(["check", str(path), "--site", str(SAMPLE_SITE)]) == EXIT_REFUSED
    assert message in capsys.readouterr().err


def test_the_check_command_refuses_a_return_with_no_departure(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "returns.toml"
    path.write_text(
        'start = "2026-11-24T11:00"\nduration_minutes = 8\n'
        '[[events]]\nname = "node-returns"\nkind = "node-returns"\nat_minutes = 2\n'
        f'node = "{BURNER_NODE}"\n'
        '[[expectations]]\nkind = "no-retained-command"\ndescription = "none"\n'
    )
    assert scenario_runner.main(["check", str(path), "--site", str(SAMPLE_SITE)]) == EXIT_REFUSED
    assert "which no earlier event took offline" in capsys.readouterr().err


def test_a_role_wired_on_two_nodes_names_no_single_node() -> None:
    site = SiteNodes.from_lines(["a-pi", "b-pi"], [("greenhouse", "lights", "a-pi"),
                                                   ("greenhouse", "lights", "b-pi")])  # fmt: skip
    with pytest.raises(ScenarioError, match="2 nodes"):
        site.resolve("greenhouse/lights")


@pytest.mark.parametrize("path", sorted(SCENARIOS_DIR.glob("*.toml")), ids=lambda path: path.stem)
def test_every_committed_scenario_fits_the_sample_site(path: Path) -> None:
    assert scenario_runner.main(["check", str(path), "--site", str(SAMPLE_SITE)]) == EXIT_PASSED


def sighting(online: bool, latest_reading_at: str | None = "2026-11-24T19:00:00Z") -> NodeSighting:
    return NodeSighting(online, latest_reading_at)


def observe_nodes(minute: float, sim_time: str, **nodes_by_server) -> Observation:
    return replace(observe(minute), sim_time=sim_time, nodes_by_server=nodes_by_server)


def judge_after_node_goes(expectation: dict, observations: list[Observation]):
    scenario = read_scenario(
        "lost",
        build_scenario(
            events=build_node_events(GOES_CLEANLY, RETURNS),
            expectations=[{"after": "node-goes", "description": "x", **expectation}],
        ),
    )
    [judge] = appoint_judges(name_nodes_by_slug(scenario, {BURNER_NODE: "north-pi"}))
    for observation in observations:
        judge.observe(observation)
    judge.finish(observations[-1])
    return judge.verdict


def test_node_offline_within_passes_once_the_leader_shows_it_offline() -> None:
    expectation = {"kind": "node-offline-within", "node": BURNER_NODE, "within_minutes": 1}
    verdict = judge_after_node_goes(expectation, [
        observe_nodes(2.1, "2026-11-24T11:02:06-08:00", leader={"north-pi": sighting(True)}),
        observe_nodes(2.2, "2026-11-24T11:02:12-08:00", leader={"north-pi": sighting(False)}),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 2.2)


def observe_pins(minute: float, pin_states: dict | None) -> Observation:
    return replace(observe(minute), pin_states=pin_states)


PINS_UNKNOWN = {"kind": "pins-unknown-within", "node": BURNER_NODE, "within_minutes": 1}


def test_pins_unknown_passes_when_every_pin_the_leader_knew_is_unknown() -> None:
    verdict = judge_after_node_goes(PINS_UNKNOWN, [
        observe_pins(2.1, {"north-pi": {5: "on"}}),
        observe_pins(2.2, {"north-pi": {5: "unknown"}, "south-pi": {21: "off"}}),
    ])  # fmt: skip
    assert verdict.status == STATUS_PASSED


def test_pins_reported_off_after_the_node_went_are_a_failure_not_unknown() -> None:
    verdict = judge_after_node_goes(PINS_UNKNOWN, [
        observe_pins(2.1, {"north-pi": {5: "off"}}),
        observe_pins(3.5, {"north-pi": {5: "off"}}),
    ])  # fmt: skip
    assert verdict.status == STATUS_FAILED
    assert "unknown to the leader" in verdict.detail


def test_pins_known_passes_once_a_fresh_state_replaces_unknown() -> None:
    expectation = {"kind": "pins-known-within", "node": BURNER_NODE, "within_minutes": 2}
    verdict = judge_after_node_goes(expectation, [
        observe_pins(2.1, {"north-pi": {5: "unknown"}}),
        observe_pins(2.5, {"north-pi": {5: "off"}}),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 2.5)


RECONNECTS = {"kind": "every-node-reconnects-within", "within_minutes": 1}
BEFORE_EVENT = "2026-11-24T19:01:00Z"
AFTER_EVENT = "2026-11-24T19:02:30Z"


def test_a_node_still_online_from_before_the_restart_has_not_reconnected() -> None:
    stale = {"north-pi": sighting(True, BEFORE_EVENT)}
    verdict = judge_after_node_goes(RECONNECTS, [
        observe_nodes(2.0, "2026-11-24T11:02:00-08:00", leader=stale, follower=stale),
        observe_nodes(3.5, "2026-11-24T11:03:30-08:00", leader=stale, follower=stale),
    ])  # fmt: skip
    assert verdict.status == STATUS_FAILED


def test_every_node_reconnects_once_both_servers_have_a_fresh_reading_from_each() -> None:
    fresh = {"north-pi": sighting(True, AFTER_EVENT), "spare-pi": sighting(True, None)}
    verdict = judge_after_node_goes(RECONNECTS, [
        observe_nodes(2.0, "2026-11-24T11:02:00-08:00", leader=fresh),
        observe_nodes(2.6, "2026-11-24T11:02:36-08:00", leader=fresh, follower=fresh),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 2.6), "a silent follower is not back"


def test_a_node_with_no_readings_that_stays_offline_has_not_reconnected() -> None:
    nodes = {"north-pi": sighting(True, AFTER_EVENT), "spare-pi": sighting(False, None)}
    verdict = judge_after_node_goes(RECONNECTS, [
        observe_nodes(2.0, "2026-11-24T11:02:00-08:00", leader=nodes, follower=nodes),
        observe_nodes(3.5, "2026-11-24T11:03:30-08:00", leader=nodes, follower=nodes),
    ])  # fmt: skip
    assert verdict.status == STATUS_FAILED


NO_RELAY_CHANGES = {"kind": "no-relay-changes", "for_minutes": 2}


def test_no_relay_changes_passes_once_its_window_closes_with_every_relay_held() -> None:
    verdict = judge_after_node_goes(NO_RELAY_CHANGES, [
        observe(1.9, is_burner_running=True), observe(2.1, is_burner_running=True),
        observe(4.1, is_burner_running=True), observe(5, is_burner_running=False),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_PASSED, 4.1)


def test_no_relay_changes_fails_at_the_first_switch_inside_its_window() -> None:
    verdict = judge_after_node_goes(NO_RELAY_CHANGES, [
        observe(1.9, is_burner_running=True), observe(3, is_burner_running=False),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 3)
    assert "greenhouse co2_generator switched off" in verdict.detail


def test_no_relay_changes_fails_when_the_timeline_ends_inside_its_window() -> None:
    verdict = judge_after_node_goes(NO_RELAY_CHANGES, [observe(1.9), observe(3)])
    assert verdict.status == STATUS_FAILED
    assert "before its 2-minute window closed" in verdict.detail


SCENARIOS_WATCHING_EVERY_RELAY = [
    scenario
    for scenario in map(load_scenario, sorted(SCENARIOS_DIR.glob("*.toml")))
    if any(expectation.kind == EXPECT_NO_RELAY_CHANGES for expectation in scenario.expectations)
]
LOOKS_BETWEEN_A_CLOSED_WINDOW_AND_THE_NEXT_EVENT = 3

watching_every_relay = pytest.mark.parametrize(
    "scenario", SCENARIOS_WATCHING_EVERY_RELAY, ids=lambda scenario: scenario.name
)


def read_thermostat_rules_by_zone() -> dict[str, dict[str, dict]]:
    """The rules that switch each heated zone's relays on the sample site, by zone and role."""
    heated_zones = load_heated_zones(HEATED_ZONES_MODEL)
    return {
        zone["slug"]: {
            role: zone["rules_config"]["rules"][role]
            for role in zone["rules_config"]["enabledRoles"]
        }
        for zone in read_site_snapshot(SAMPLE_SITE).zones
        if zone["slug"] in heated_zones
    }


def build_sample_world() -> World:
    """No line is written, so every normally closed contact heats, as it does after start-up."""
    model = Model.load(GREENHOUSE_MODEL)
    heated_zones = load_heated_zones(HEATED_ZONES_MODEL)
    plan = plan_environment(read_site_snapshot(SAMPLE_SITE), model, heated_zones)
    return World(
        plan.extend_model(model),
        plan.fixtures,
        air=plan.air,
        heated_zones=plan.extend_heated_zones(heated_zones),
    )


def list_zone_temps_while_heated(scenario: Scenario, zone: str) -> list[float]:
    world = build_sample_world()
    world.set_conditions(heated_zone_temps_c=scenario.conditions.heated_zones)
    step_minutes = POLL_SECONDS / SECONDS_PER_MINUTE
    start_minute_of_day = scenario.start.hour * 60 + scenario.start.minute
    temps_c = [world.heated_zone_temps_c[zone]]
    minute = 0.0
    while minute < scenario.duration_minutes:
        world.set_outdoor_temp(scenario.calculate_outdoor_c(minute))
        world.step(step_minutes, start_minute_of_day + minute)
        minute += step_minutes
        temps_c.append(world.heated_zone_temps_c[zone])
    return temps_c


def test_the_scenarios_that_watch_every_relay_are_the_ones_checked() -> None:
    names = {scenario.name for scenario in SCENARIOS_WATCHING_EVERY_RELAY}
    assert {"node-killed", "broker-restart"} <= names


@watching_every_relay
def test_a_scenario_watching_every_relay_keeps_each_heated_zone_calling_for_heat(
    scenario: Scenario,
) -> None:
    for zone, rules in read_thermostat_rules_by_zone().items():
        assert zone in scenario.conditions.heated_zones, (
            f"{zone} starts at whatever temperature start-up left it at, so its rules may switch"
        )
        warmest_c = max(list_zone_temps_while_heated(scenario, zone))
        for role, rule in rules.items():
            assert warmest_c < rule["onAtC"], (
                f"{zone} reaches {warmest_c:.2f} C, where its {role} may rest"
            )


@watching_every_relay
def test_no_event_falls_where_a_watch_over_every_relay_is_closing(scenario: Scenario) -> None:
    """The first look past the close decides, and a returning node claims its lines at failsafe."""
    margin_minutes = (
        LOOKS_BETWEEN_A_CLOSED_WINDOW_AND_THE_NEXT_EVENT * POLL_SECONDS / SECONDS_PER_MINUTE
    )
    for expectation in scenario.expectations:
        if expectation.kind != EXPECT_NO_RELAY_CHANGES:
            continue
        opens_at = scenario.find_minute_of(expectation.after)
        closes_at = opens_at + expectation.settings["for_minutes"]
        events_as_it_closes = [
            event.name
            for event in scenario.events
            if opens_at < event.at_minutes < closes_at + margin_minutes
        ]
        assert events_as_it_closes == []


def evaluated(utc_time: str, local_minutes: int) -> RulesSighting:
    return RulesSighting(f"2026-03-08T{utc_time}Z", local_minutes, "America/Vancouver")


def observe_evaluations(*evaluations: RulesSighting) -> list[Observation]:
    return [
        replace(observe(index * 0.1), rules_evaluation=evaluation)
        for index, evaluation in enumerate(evaluations)
    ]


ONCE_PER_STEP = {"kind": "rules-evaluated-once-per-step", "description": "x", "step_seconds": 10}
LOCAL_TIME = {"kind": "rules-follow-local-time", "description": "x"}
# Clocks go forward at 10:00 UTC on 2026-03-08: 01:59 PST is followed by 03:00 PDT.
ACROSS_SPRING_FORWARD = (
    evaluated("09:59:50", 1 * 60 + 59),
    evaluated("09:59:50", 1 * 60 + 59),
    evaluated("10:00:00", 3 * 60),
    evaluated("10:00:10", 3 * 60),
)


def test_rules_evaluated_once_per_step_counts_each_evaluation_once_however_often_seen() -> None:
    verdict = judge_one(ONCE_PER_STEP, observe_evaluations(*ACROSS_SPRING_FORWARD))
    assert verdict.status == STATUS_PASSED
    assert verdict.detail.startswith("3 evaluations")


@pytest.mark.parametrize(
    ("second_at", "message"), [("09:59:52", "evaluated twice"), ("10:00:20", "no evaluation")]
)
def test_rules_evaluated_once_per_step_fails_a_double_or_a_missing_evaluation(
    second_at: str, message: str
) -> None:
    verdict = judge_one(
        ONCE_PER_STEP, observe_evaluations(evaluated("09:59:50", 119), evaluated(second_at, 180))
    )
    assert verdict.status == STATUS_FAILED
    assert message in verdict.detail


def test_rules_follow_local_time_across_spring_forward() -> None:
    verdict = judge_one(LOCAL_TIME, observe_evaluations(*ACROSS_SPRING_FORWARD))
    assert verdict.status == STATUS_PASSED
    assert "UTC-0800 to UTC-0700" in verdict.detail


def test_rules_that_kept_standard_time_after_the_change_fail() -> None:
    kept_standard_time = evaluated("10:00:10", 2 * 60)
    verdict = judge_one(
        LOCAL_TIME, observe_evaluations(evaluated("09:59:50", 119), kept_standard_time)
    )
    assert verdict.status == STATUS_FAILED
    assert "judged 02:00 at 03:00 UTC-0700" in verdict.detail


def test_rules_follow_local_time_fails_a_timeline_that_never_crossed_a_change() -> None:
    verdict = judge_one(
        LOCAL_TIME, observe_evaluations(evaluated("09:00:00", 60), evaluated("09:00:10", 60))
    )
    assert verdict.status == STATUS_FAILED
    assert "never crossed" in verdict.detail


HOLDS_ACROSS_THE_CHANGE = {
    "kind": "holds", "description": "x", "after": "clocks-change",
    "zone": "greenhouse", "role": "co2_generator",
}  # fmt: skip


def observe_at(minute: float, sim_time: str, is_burner_running: bool) -> Observation:
    return replace(observe(minute, is_burner_running=is_burner_running), sim_time=sim_time)


def test_a_window_after_the_clocks_change_opens_at_the_first_look_in_the_new_offset() -> None:
    verdict = judge_one(HOLDS_ACROSS_THE_CHANGE, [
        observe_at(7.5, "2026-03-08T09:59:40+00:00", is_burner_running=False),
        observe_at(7.6, "2026-03-08T09:59:50+00:00", is_burner_running=True),
        observe_at(7.8, "2026-03-08T10:00:02+00:00", is_burner_running=True),
        observe_at(9.9, "2026-03-08T10:02:10+00:00", is_burner_running=True),
    ])  # fmt: skip
    assert (verdict.status, verdict.detail) == (STATUS_PASSED, "greenhouse co2_generator held on")


def test_a_burner_that_stops_after_the_clocks_change_fails_holds() -> None:
    verdict = judge_one(HOLDS_ACROSS_THE_CHANGE, [
        observe_at(7.6, "2025-11-02T08:59:50+00:00", is_burner_running=True),
        observe_at(7.8, "2025-11-02T09:00:02+00:00", is_burner_running=True),
        observe_at(8.5, "2025-11-02T09:00:44+00:00", is_burner_running=False),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 8.5)
    assert "switched off" in verdict.detail


def test_a_window_after_the_clocks_change_fails_when_they_never_change() -> None:
    verdict = judge_one(HOLDS_ACROSS_THE_CHANGE, [
        observe_at(0, "2026-11-24T10:00:00+00:00", is_burner_running=True),
        observe_at(5, "2026-11-24T10:05:00+00:00", is_burner_running=True),
    ])  # fmt: skip
    assert verdict.status == STATUS_FAILED
    assert "the clocks never changed" in verdict.detail


def test_running_within_after_the_clocks_change_ignores_a_run_before_it() -> None:
    expectation = {
        "kind": "running-within", "description": "on", "after": "clocks-change",
        "zone": "greenhouse", "role": "co2_generator", "within_minutes": 1,
    }  # fmt: skip
    verdict = judge_one(expectation, [
        observe_at(7.6, "2026-03-08T09:59:50+00:00", is_burner_running=True),
        observe_at(7.8, "2026-03-08T10:00:02+00:00", is_burner_running=False),
        observe_at(9.0, "2026-03-08T10:01:14+00:00", is_burner_running=True),
    ])  # fmt: skip
    assert (verdict.status, verdict.minute) == (STATUS_FAILED, 9.0)


DST_SCENARIO_SIM_TIMES = {
    "spring-forward": (
        "2026-03-08T09:53:00+00:00", "2026-03-08T09:57:00+00:00",
        "2026-03-08T10:00:02+00:00", "2026-03-08T10:02:00+00:00",
    ),
    "fall-back": (
        "2025-11-02T08:53:00+00:00", "2025-11-02T08:57:00+00:00",
        "2025-11-02T09:00:02+00:00", "2025-11-02T09:02:00+00:00",
    ),
}  # fmt: skip


def judge_the_burner_expectations_of(scenario_name: str, runs: list[bool]) -> set[str]:
    sim_times = DST_SCENARIO_SIM_TIMES[scenario_name]
    observations = [
        observe_at(minute, sim_time, is_burner_running)
        for minute, (sim_time, is_burner_running) in enumerate(zip(sim_times, runs, strict=True))
    ]
    burner_judges = [
        judge
        for judge in appoint_judges(load_scenario(SCENARIOS_DIR / f"{scenario_name}.toml"))
        if judge.settings.get("role") == "co2_generator"
    ]
    for judge in burner_judges:
        for observation in observations:
            judge.observe(observation)
        judge.finish(observations[-1])
    return {judge.verdict.status for judge in burner_judges}


@pytest.mark.parametrize("scenario_name", DST_SCENARIO_SIM_TIMES)
def test_a_dst_scenario_fails_a_burner_that_ran_early_then_stayed_off_across_the_change(
    scenario_name: str,
) -> None:
    ran_early_then_stayed_off = [True, False, False, False]
    assert STATUS_FAILED in judge_the_burner_expectations_of(
        scenario_name, ran_early_then_stayed_off
    )


@pytest.mark.parametrize("scenario_name", DST_SCENARIO_SIM_TIMES)
def test_a_dst_scenario_passes_a_burner_held_on_across_the_change(scenario_name: str) -> None:
    assert judge_the_burner_expectations_of(scenario_name, [True] * 4) == {STATUS_PASSED}


PROBLEM_REPORTED = {
    "kind": "problem-reported-within", "description": "x", "mentions": "co2_generator",
    "within_minutes": 2,
}  # fmt: skip


def test_problem_reported_within_passes_when_the_leader_names_it() -> None:
    reported = ("burner co2_generator running while commanded off",)
    verdict = judge_one(
        PROBLEM_REPORTED,
        [replace(observe(0), problems=()), replace(observe(1), problems=reported)],
    )
    assert verdict.status == STATUS_PASSED


def test_problem_reported_within_fails_when_nothing_notices() -> None:
    verdict = judge_one(
        PROBLEM_REPORTED, [replace(observe(0), problems=()), replace(observe(3), problems=())]
    )
    assert verdict.status == STATUS_FAILED


def test_the_leaders_last_transition_per_pin_is_its_current_word() -> None:
    transitions = [
        {"nodeId": "north-pi", "pin": 5, "known": True, "energised": True},
        {"nodeId": "north-pi", "pin": 5, "known": False, "energised": None},
        {"nodeId": "south-pi", "pin": 12, "known": True, "energised": None},
        {"nodeId": "south-pi", "pin": 21, "known": True, "energised": False},
    ]
    assert read_latest_pin_states(transitions) == {
        "north-pi": {5: "unknown"},
        "south-pi": {12: "known", 21: "off"},
    }


class FakeProcesses:
    def __init__(self) -> None:
        self.calls: list[tuple] = []

    def stop_node(self, node: str, how: str) -> int:
        self.calls.append(("stop", node, how))
        return 101

    def start_node(self, node: str) -> int:
        self.calls.append(("start", node))
        return 102

    def restart_broker(self) -> int:
        self.calls.append(("restart",))
        return 103


def test_node_and_broker_events_act_on_the_environments_processes_not_the_world() -> None:
    environment = FakeEnvironment()
    processes = FakeProcesses()
    scenario = read_scenario(
        "lost",
        build_scenario(
            events=build_node_events(
                ("node-goes", "node-goes-offline", 2, {"node": "north-pi", "how": "last-will"}),
                ("broker-restarts", "broker-restarts", 3, {}),
                ("node-returns", "node-returns", 5, {"node": "north-pi"}),
            ),
            expectations=[NO_RETAINED],
        ),
    )
    ScenarioRun(scenario, environment, FakeBroker(), "scenario-test", processes).play()

    assert processes.calls == [("stop", "north-pi", "last-will"), ("restart",),
                               ("start", "north-pi")]  # fmt: skip
    assert not [path for path, _payload in environment.posts if path.startswith("/faults")]


class LeaderTurnedProduction(FakeEnvironment):
    def __init__(self) -> None:
        super().__init__()
        self.health_reads = 0

    def read_health(self) -> dict:
        self.health_reads += 1
        is_after_settling = self.health_reads > 1
        return {**super().read_health(), "environment": "production" if is_after_settling else (
            self.environment)}  # fmt: skip


def test_a_process_event_is_refused_once_the_leader_names_another_environment() -> None:
    processes = FakeProcesses()
    scenario = read_scenario(
        "lost", build_scenario(events=build_node_events(GOES_CLEANLY), expectations=[NO_RETAINED])
    )
    run = ScenarioRun(scenario, LeaderTurnedProduction(), FakeBroker(), "scenario-test", processes)
    with pytest.raises(ScenarioError, match="only ever plays against its own"):
        run.play()
    assert processes.calls == []


def test_a_run_dir_of_another_environment_is_refused(tmp_path: Path) -> None:
    (tmp_path / "staging").mkdir()
    exit_code = scenario_runner.main(
        [
            "run", str(SCENARIOS_DIR / "broker-restart.toml"), "--environment", "scenario-test",
            "--world-url", "http://world", "--leader-url", "http://leader", "--broker-port", "1",
            "--observer-password-file", str(tmp_path / "password"), "--out", str(tmp_path),
            "--run-dir", str(tmp_path / "staging"), "--start-agent", str(tmp_path / "start"),
        ]
    )  # fmt: skip
    assert exit_code == EXIT_REFUSED


def test_a_report_marks_the_daylight_saving_change_and_a_node_shown_offline(
    tmp_path: Path,
) -> None:
    offline = {LEADER: {"north-pi": sighting(False)}}
    observations = [
        replace(observe(0), sim_time="2026-03-08T01:59:50-08:00"),
        replace(observe(0.2), sim_time="2026-03-08T03:00:02-07:00", nodes_by_server=offline),
    ]
    scenario = read_scenario("spring", build_scenario())
    report = write_report(tmp_path, scenario, observations, [], appoint_judges(scenario))
    page = report.read_text()
    assert "clocks go forward" in page
    assert "offline: north-pi" in page


FROST_PROTECTION_APPLIED = {
    "name": "greenhouse-drops-the-burner", "kind": "template-applied", "at_minutes": 2,
    "zone": "greenhouse", "template": "frost-protection",
}  # fmt: skip


def read_template_scenario() -> Scenario:
    return read_scenario(
        "template",
        build_scenario(events=[FROST_PROTECTION_APPLIED], expectations=[NO_RETAINED]),
    )


def test_a_template_event_applies_it_to_the_zone_through_the_leader(
    capsys: pytest.CaptureFixture[str],
) -> None:
    environment = FakeEnvironment()
    applied: list[tuple[str, str]] = []

    def apply_template(zone_slug: str, template: str) -> dict:
        applied.append((zone_slug, template))
        return {"droppedDevices": [{"deviceName": "CO2 burner", "outcome": "switched-off"}]}

    environment.apply_template = apply_template
    ScenarioRun(read_template_scenario(), environment, FakeBroker(), "scenario-test").play()

    assert applied == [("greenhouse", "frost-protection")]
    assert '{"CO2 burner": "switched-off"}' in capsys.readouterr().out


def test_a_template_event_is_refused_once_the_leader_names_another_environment() -> None:
    environment = LeaderTurnedProduction()
    applied: list[tuple[str, str]] = []
    environment.apply_template = lambda zone, template: applied.append((zone, template))
    run = ScenarioRun(read_template_scenario(), environment, FakeBroker(), "scenario-test")

    with pytest.raises(ScenarioError, match="only ever plays against its own"):
        run.play()
    assert applied == []


def answer_with_one_zone(monkeypatch: pytest.MonkeyPatch, answer_apply) -> None:
    def request_json(method: str, url: str, payload: dict | None = None, **_timeouts) -> object:
        if method == "GET":
            return [{"id": "zone-1", "slug": "greenhouse"}]
        return answer_apply(url, payload)

    monkeypatch.setattr(scenario_runner, "request_json", request_json)


def test_the_leader_is_asked_for_the_template_by_the_zones_id(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answer_with_one_zone(monkeypatch, lambda url, payload: {"url": url, "payload": payload})
    client = scenario_runner.EnvironmentClient("http://world", "http://leader")

    assert client.apply_template("greenhouse", "frost-protection") == {
        "url": "http://leader/api/zones/zone-1/template",
        "payload": {"template": "frost-protection"},
    }
    with pytest.raises(ScenarioError, match="the leader has no zone 'attic'"):
        client.apply_template("attic", "frost-protection")


def test_a_template_the_leader_refuses_stops_the_scenario_with_its_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(url: str, _payload: dict | None) -> dict:
        body = io.BytesIO(b'{"code": "HEAT_NOT_CONFIRMED_ON"}')
        raise urllib.error.HTTPError(url, 409, "Conflict", Message(), body)

    answer_with_one_zone(monkeypatch, refuse)
    client = scenario_runner.EnvironmentClient("http://world", "http://leader")

    with pytest.raises(ScenarioError, match="with 409: .*HEAT_NOT_CONFIRMED_ON"):
        client.apply_template("greenhouse", "frost-protection")
