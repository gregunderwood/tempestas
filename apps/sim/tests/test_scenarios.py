"""Scenario files, the expectations judged as one runs, and the report it leaves."""

from __future__ import annotations

import io
import subprocess
import urllib.error
from datetime import datetime, timedelta
from email.message import Message
from pathlib import Path

import pytest

from tempestas_sim import scenario_runner
from tempestas_sim.expectations import (
    STATUS_FAILED,
    STATUS_PASSED,
    STATUS_SKIPPED,
    Observation,
    appoint_judges,
)
from tempestas_sim.scenario import (
    LOCAL_TZ,
    ScenarioError,
    load_scenario,
    read_scenario,
)
from tempestas_sim.scenario_runner import (
    EXIT_FAILED,
    EXIT_PASSED,
    EXIT_REFUSED,
    BrokerLook,
    ScenarioRun,
    describe_event_request,
    read_observation,
)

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
        }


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
