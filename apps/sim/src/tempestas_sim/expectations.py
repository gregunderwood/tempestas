"""Judging a scenario's expectations as it runs, from what the world and the leader report."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from .scenario import (
    CLOCKS_CHANGE,
    EXPECT_EVERY_NODE_RECONNECTS_WITHIN,
    EXPECT_HOLDS,
    EXPECT_NEVER_BELOW,
    EXPECT_NO_RELAY_CHANGES,
    EXPECT_NO_RETAINED_COMMAND,
    EXPECT_NODE_OFFLINE_WITHIN,
    EXPECT_OFF_WITHIN,
    EXPECT_PINS_KNOWN_WITHIN,
    EXPECT_PINS_UNKNOWN_WITHIN,
    EXPECT_PROBLEM_REPORTED_WITHIN,
    EXPECT_RULES_EVALUATED_ONCE_PER_STEP,
    EXPECT_RULES_FOLLOW_LOCAL_TIME,
    EXPECT_RUNNING_WITHIN,
    EXPECT_STALE_REPORTED_WITHIN,
    OPENS_WHEN_SEEN,
    Expectation,
    Scenario,
    read_local_offset,
)

STATUS_PENDING = "pending"
STATUS_PASSED = "passed"
STATUS_FAILED = "failed"
STATUS_SKIPPED = "skipped"
LEADER = "leader"
FOLLOWER = "follower"
SERVERS = (LEADER, FOLLOWER)
PIN_UNKNOWN = "unknown"
# Known to the leader, though its last transition does not say which way the pin went.
PIN_KNOWN = "known"
PIN_ON = "on"
PIN_OFF = "off"
MINUTES_PER_HOUR = 60
# A step this much shorter than expected is a second evaluation, this much longer a missing one.
STEP_TOLERANCE = 0.5


@dataclass(frozen=True)
class NodeSighting:
    """One node as a server's Hardware page shows it."""

    online: bool
    latest_reading_at: str | None


@dataclass(frozen=True)
class RulesSighting:
    """The leader's latest rules evaluation: when it ran, and the local time it ran at."""

    evaluated_at: str
    minutes_since_midnight_local: int
    timezone: str


@dataclass(frozen=True)
class Observation:
    """One look at the environment, `minute` sim minutes into the timeline."""

    minute: float
    sim_time: str
    outdoor_c: float
    co2_ppm: float
    temps_c: dict[str, float]
    # Any line of the role running, keyed by (zone, role), for every role wired in the world.
    running: dict[tuple[str, str], bool]
    # None when the leader did not answer, which is not the same as nothing stale.
    stale_roles: frozenset[str] | None
    # None when nobody looked this time.
    retained_commands: tuple[str, ...] | None = None
    # Each server's nodes by slug, under "leader" and "follower"; a silent server is absent.
    nodes_by_server: dict[str, dict[str, NodeSighting]] = field(default_factory=dict)
    # The leader's last word on each pin since the timeline began: "on", "off" or "unknown".
    pin_states: dict[str, dict[int, str]] | None = None
    rules_evaluation: RulesSighting | None = None
    problems: tuple[str, ...] | None = None

    @property
    def wired_zones(self) -> set[str]:
        return {zone for zone, _role in self.running}


@dataclass
class Verdict:
    status: str = STATUS_PENDING
    minute: float | None = None
    detail: str = ""

    @property
    def is_decided(self) -> bool:
        return self.status != STATUS_PENDING


class Judge:
    """Watches one expectation; decides as soon as it can, or at the end of the timeline."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        self.expectation = expectation
        self.opens_at_minute = opens_at_minute
        self.first_local_offset: timedelta | None = None
        self.verdict = Verdict()

    @property
    def settings(self) -> dict:
        return self.expectation.settings

    @property
    def knows_when_it_opens(self) -> bool:
        return self.opens_at_minute != OPENS_WHEN_SEEN

    def observe(self, observation: Observation) -> None:
        if self.verdict.is_decided:
            return
        if self.expectation.after == CLOCKS_CHANGE:
            self.open_if_the_clocks_changed(observation)
        if observation.minute < self.opens_at_minute:
            self.look_before_window(observation)
            return
        self.judge(observation)

    def open_if_the_clocks_changed(self, observation: Observation) -> None:
        local_offset = read_local_offset(observation.sim_time)
        if self.first_local_offset is None:
            self.first_local_offset = local_offset
        elif local_offset != self.first_local_offset and not self.knows_when_it_opens:
            self.opens_at_minute = observation.minute

    def finish(self, last_observation: Observation | None) -> None:
        if self.verdict.is_decided:
            return
        if last_observation is None:
            self.fail(None, "the environment was never observed")
            return
        if not self.knows_when_it_opens:
            self.fail(last_observation.minute, "the clocks never changed, so it never opened")
            return
        self.conclude(last_observation)

    def look_before_window(self, observation: Observation) -> None:
        pass

    def judge(self, observation: Observation) -> None:
        raise NotImplementedError

    def conclude(self, last_observation: Observation) -> None:
        raise NotImplementedError

    def succeed(self, minute: float, detail: str) -> None:
        self.verdict = Verdict(STATUS_PASSED, minute, detail)

    def fail(self, minute: float | None, detail: str) -> None:
        self.verdict = Verdict(STATUS_FAILED, minute, detail)


class NeverBelowJudge(Judge):
    """A floor per zone; a zone this site does not wire is skipped, so one file fits many sites."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.lowest_c: dict[str, float] = {}

    def judge(self, observation: Observation) -> None:
        for zone, floor_c in self.settings["floors_c"].items():
            if zone not in observation.wired_zones or zone not in observation.temps_c:
                continue
            temp_c = observation.temps_c[zone]
            self.lowest_c[zone] = min(temp_c, self.lowest_c.get(zone, temp_c))
            if temp_c < floor_c:
                self.fail(observation.minute, f"{zone} fell to {temp_c:.2f} C, below {floor_c} C")
                return

    def conclude(self, last_observation: Observation) -> None:
        if not self.lowest_c:
            self.verdict = Verdict(
                STATUS_SKIPPED, None, "no zone it names is wired in this environment"
            )
            return
        lowest = ", ".join(f"{zone} {temp_c:.2f} C" for zone, temp_c in self.lowest_c.items())
        self.succeed(last_observation.minute, f"lowest: {lowest}")


class WithinJudge(Judge):
    """Passes the first time its condition is seen inside the window, fails once it closes."""

    @property
    def closes_at_minute(self) -> float:
        return self.opens_at_minute + float(self.settings["within_minutes"])

    def judge(self, observation: Observation) -> None:
        if observation.minute > self.closes_at_minute:
            self.fail(observation.minute, f"not {self.describe_condition()} in time")
            return
        if self.is_met(observation):
            elapsed = observation.minute - self.opens_at_minute
            self.succeed(observation.minute, f"{self.describe_condition()} after {elapsed:.1f} min")

    def conclude(self, last_observation: Observation) -> None:
        self.fail(last_observation.minute, f"never {self.describe_condition()}")

    def is_met(self, observation: Observation) -> bool:
        raise NotImplementedError

    def describe_condition(self) -> str:
        raise NotImplementedError


class RunningWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        return observation.running.get((self.settings["zone"], self.settings["role"]), False)

    def describe_condition(self) -> str:
        return f"{self.settings['zone']} {self.settings['role']} running"


class OffWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        line = (self.settings["zone"], self.settings["role"])
        return line in observation.running and not observation.running[line]

    def describe_condition(self) -> str:
        return f"every {self.settings['zone']} {self.settings['role']} off"


class StaleReportedWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        return (
            observation.stale_roles is not None and self.settings["role"] in observation.stale_roles
        )

    def describe_condition(self) -> str:
        return f"{self.settings['role']} reported stale by the leader"


class HoldsJudge(Judge):
    """Whatever the role was doing when its window opened, it is still doing at the end."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.held_running: bool | None = None

    @property
    def line(self) -> tuple[str, str]:
        return (self.settings["zone"], self.settings["role"])

    def look_before_window(self, observation: Observation) -> None:
        # Held is what the last look before the event saw, so a switch in the same poll counts.
        if self.line in observation.running:
            self.held_running = observation.running[self.line]

    def judge(self, observation: Observation) -> None:
        if self.line not in observation.running:
            self.fail(observation.minute, f"no {self.line[1]} is wired in {self.line[0]}")
            return
        is_running = observation.running[self.line]
        if self.held_running is None:
            self.held_running = is_running
            return
        if is_running != self.held_running:
            self.fail(observation.minute, f"{self.describe_line()} switched {describe(is_running)}")

    def conclude(self, last_observation: Observation) -> None:
        if self.held_running is None:
            self.fail(last_observation.minute, "the window never opened")
            return
        self.succeed(
            last_observation.minute, f"{self.describe_line()} held {describe(self.held_running)}"
        )

    def describe_line(self) -> str:
        return f"{self.line[0]} {self.line[1]}"


class NoRetainedCommandJudge(Judge):
    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.looks = 0

    def judge(self, observation: Observation) -> None:
        if observation.retained_commands is None:
            return
        if observation.retained_commands:
            topics = ", ".join(observation.retained_commands)
            self.fail(observation.minute, f"retained on {topics}")
            return
        self.looks += 1

    def conclude(self, last_observation: Observation) -> None:
        if self.looks == 0:
            self.fail(last_observation.minute, "the broker was never checked")
            return
        self.succeed(last_observation.minute, f"none in {self.looks} looks at the broker")


class NodeOfflineWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        sighting = observation.nodes_by_server.get(LEADER, {}).get(self.settings["node"])
        return sighting is not None and not sighting.online

    def describe_condition(self) -> str:
        return f"{self.settings['node']} shown offline by the leader"


class PinsUnknownWithinJudge(WithinJudge):
    """Stale is not off: every pin the leader knew must read unknown, not its last level."""

    def is_met(self, observation: Observation) -> bool:
        states = list_pin_states(observation, self.settings["node"])
        return bool(states) and all(state == PIN_UNKNOWN for state in states)

    def describe_condition(self) -> str:
        return f"every pin of {self.settings['node']} unknown to the leader"


class PinsKnownWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        states = list_pin_states(observation, self.settings["node"])
        return bool(states) and PIN_UNKNOWN not in states

    def describe_condition(self) -> str:
        return f"every pin of {self.settings['node']} known to the leader again"


def list_pin_states(observation: Observation, node: str) -> list[str]:
    if observation.pin_states is None:
        return []
    return list(observation.pin_states.get(node, {}).values())


class ProblemReportedWithinJudge(WithinJudge):
    def is_met(self, observation: Observation) -> bool:
        mentions = str(self.settings["mentions"]).lower()
        return any(mentions in problem.lower() for problem in observation.problems or ())

    def describe_condition(self) -> str:
        return f"a problem mentioning {self.settings['mentions']!r} in the leader's health"


class EveryNodeReconnectsWithinJudge(WithinJudge):
    """Every node online on every server, each that reports with a reading since the window opened.

    Online alone proves nothing after a broker restart: the retained status from before it counts.
    """

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.opened_at: datetime | None = None

    def judge(self, observation: Observation) -> None:
        if self.opened_at is None:
            self.opened_at = datetime.fromisoformat(observation.sim_time)
        super().judge(observation)

    def is_met(self, observation: Observation) -> bool:
        return all(
            server in observation.nodes_by_server
            and self.has_every_node_reported_since(observation.nodes_by_server[server])
            for server in SERVERS
        )

    def has_every_node_reported_since(self, nodes: dict[str, NodeSighting]) -> bool:
        reporting_nodes = [node for node in nodes.values() if node.latest_reading_at is not None]
        return (
            bool(reporting_nodes)
            and all(node.online for node in nodes.values())
            and all(self.is_fresh(node.latest_reading_at) for node in reporting_nodes)
        )

    def is_fresh(self, reading_at: str) -> bool:
        return datetime.fromisoformat(reading_at) > self.opened_at

    def describe_condition(self) -> str:
        return "every node online on both servers, each that reports with a fresh reading"


class NoRelayChangesJudge(Judge):
    """Every relay does, until the window closes, what it did just before the window opened."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.held: dict[tuple[str, str], bool] = {}

    @property
    def closes_at_minute(self) -> float:
        return self.opens_at_minute + float(self.settings["for_minutes"])

    def look_before_window(self, observation: Observation) -> None:
        self.held = dict(observation.running)

    def judge(self, observation: Observation) -> None:
        if not self.held:
            self.held = dict(observation.running)
        for line, was_running in self.held.items():
            is_running = observation.running.get(line, was_running)
            if is_running != was_running:
                zone, role = line
                self.fail(observation.minute, f"{zone} {role} switched {describe(is_running)}")
                return
        if observation.minute >= self.closes_at_minute:
            self.succeed(observation.minute, f"{len(self.held)} relays held")

    def conclude(self, last_observation: Observation) -> None:
        self.fail(
            last_observation.minute,
            f"the timeline ended before its {self.settings['for_minutes']}-minute window closed",
        )


class RulesSightingJudge(Judge):
    """Sees each evaluation once, however many looks it stays the latest for."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.evaluations: list[tuple[float, RulesSighting]] = []

    def judge(self, observation: Observation) -> None:
        evaluation = observation.rules_evaluation
        if evaluation is None:
            return
        if self.evaluations and self.evaluations[-1][1].evaluated_at == evaluation.evaluated_at:
            return
        self.evaluations.append((observation.minute, evaluation))
        self.judge_evaluation(observation.minute, evaluation)

    def judge_evaluation(self, minute: float, evaluation: RulesSighting) -> None:
        raise NotImplementedError


class RulesEvaluatedOncePerStepJudge(RulesSightingJudge):
    """Judges the evaluations the polls sample, so two inside one poll show as only the second."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.gaps_s: list[float] = []

    @property
    def step_s(self) -> float:
        return float(self.settings["step_seconds"])

    def judge_evaluation(self, minute: float, evaluation: RulesSighting) -> None:
        if len(self.evaluations) < 2:
            return
        previous = datetime.fromisoformat(self.evaluations[-2][1].evaluated_at)
        gap_s = (datetime.fromisoformat(evaluation.evaluated_at) - previous).total_seconds()
        self.gaps_s.append(gap_s)
        if gap_s < self.step_s * (1 - STEP_TOLERANCE):
            self.fail(minute, f"evaluated twice {gap_s:.1f} s apart at {evaluation.evaluated_at}")
        elif gap_s > self.step_s * (1 + STEP_TOLERANCE):
            self.fail(minute, f"no evaluation for {gap_s:.1f} s before {evaluation.evaluated_at}")

    def conclude(self, last_observation: Observation) -> None:
        if not self.gaps_s:
            self.fail(last_observation.minute, "fewer than two evaluations were seen")
            return
        self.succeed(
            last_observation.minute,
            f"{len(self.evaluations)} evaluations,"
            f" {min(self.gaps_s):.1f} to {max(self.gaps_s):.1f} s apart",
        )


class RulesFollowLocalTimeJudge(RulesSightingJudge):
    """The local time the rules judged at is the wall clock's, on both sides of a DST change."""

    def __init__(self, expectation: Expectation, opens_at_minute: float) -> None:
        super().__init__(expectation, opens_at_minute)
        self.offsets: list[str] = []

    def judge_evaluation(self, minute: float, evaluation: RulesSighting) -> None:
        local = datetime.fromisoformat(evaluation.evaluated_at).astimezone(
            ZoneInfo(evaluation.timezone)
        )
        offset = local.strftime("UTC%z")
        if offset not in self.offsets:
            self.offsets.append(offset)
        expected_minutes = local.hour * MINUTES_PER_HOUR + local.minute
        if evaluation.minutes_since_midnight_local != expected_minutes:
            self.fail(
                minute,
                f"judged {format_minutes(evaluation.minutes_since_midnight_local)} at"
                f" {local:%H:%M} {offset}",
            )

    def conclude(self, last_observation: Observation) -> None:
        if len(self.offsets) < 2:
            self.fail(
                last_observation.minute,
                f"the timeline never crossed a daylight-saving change (only {self.offsets})",
            )
            return
        self.succeed(
            last_observation.minute,
            f"{len(self.evaluations)} evaluations at local time across {' to '.join(self.offsets)}",
        )


def format_minutes(minutes_since_midnight: int) -> str:
    hours, minutes = divmod(minutes_since_midnight, MINUTES_PER_HOUR)
    return f"{hours:02d}:{minutes:02d}"


def describe(is_running: bool) -> str:
    return "on" if is_running else "off"


JUDGE_BY_EXPECTATION_KIND: dict[str, type[Judge]] = {
    EXPECT_NEVER_BELOW: NeverBelowJudge,
    EXPECT_RUNNING_WITHIN: RunningWithinJudge,
    EXPECT_OFF_WITHIN: OffWithinJudge,
    EXPECT_HOLDS: HoldsJudge,
    EXPECT_STALE_REPORTED_WITHIN: StaleReportedWithinJudge,
    EXPECT_NO_RETAINED_COMMAND: NoRetainedCommandJudge,
    EXPECT_NODE_OFFLINE_WITHIN: NodeOfflineWithinJudge,
    EXPECT_PINS_UNKNOWN_WITHIN: PinsUnknownWithinJudge,
    EXPECT_PINS_KNOWN_WITHIN: PinsKnownWithinJudge,
    EXPECT_EVERY_NODE_RECONNECTS_WITHIN: EveryNodeReconnectsWithinJudge,
    EXPECT_NO_RELAY_CHANGES: NoRelayChangesJudge,
    EXPECT_RULES_EVALUATED_ONCE_PER_STEP: RulesEvaluatedOncePerStepJudge,
    EXPECT_RULES_FOLLOW_LOCAL_TIME: RulesFollowLocalTimeJudge,
    EXPECT_PROBLEM_REPORTED_WITHIN: ProblemReportedWithinJudge,
}


def appoint_judges(scenario: Scenario) -> list[Judge]:
    return [
        JUDGE_BY_EXPECTATION_KIND[expectation.kind](
            expectation, scenario.find_minute_of(expectation.after)
        )
        for expectation in scenario.expectations
    ]


def has_any_failed(judges: list[Judge]) -> bool:
    return any(judge.verdict.status == STATUS_FAILED for judge in judges)
