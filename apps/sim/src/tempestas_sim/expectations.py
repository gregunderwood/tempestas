"""Judging a scenario's expectations as it runs, from what the world and the leader report."""

from __future__ import annotations

from dataclasses import dataclass

from .scenario import (
    EXPECT_HOLDS,
    EXPECT_NEVER_BELOW,
    EXPECT_NO_RETAINED_COMMAND,
    EXPECT_OFF_WITHIN,
    EXPECT_RUNNING_WITHIN,
    EXPECT_STALE_REPORTED_WITHIN,
    Expectation,
    Scenario,
)

STATUS_PENDING = "pending"
STATUS_PASSED = "passed"
STATUS_FAILED = "failed"
STATUS_SKIPPED = "skipped"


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
        self.verdict = Verdict()

    @property
    def settings(self) -> dict:
        return self.expectation.settings

    def observe(self, observation: Observation) -> None:
        if self.verdict.is_decided or observation.minute < self.opens_at_minute:
            return
        self.judge(observation)

    def finish(self, last_observation: Observation | None) -> None:
        if self.verdict.is_decided:
            return
        if last_observation is None:
            self.fail(None, "the environment was never observed")
            return
        self.conclude(last_observation)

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

    def observe(self, observation: Observation) -> None:
        # Held is what the last look before the event saw, so a switch in the same poll counts.
        if observation.minute < self.opens_at_minute and self.line in observation.running:
            self.held_running = observation.running[self.line]
        super().observe(observation)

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


def describe(is_running: bool) -> str:
    return "on" if is_running else "off"


JUDGE_BY_EXPECTATION_KIND: dict[str, type[Judge]] = {
    EXPECT_NEVER_BELOW: NeverBelowJudge,
    EXPECT_RUNNING_WITHIN: RunningWithinJudge,
    EXPECT_OFF_WITHIN: OffWithinJudge,
    EXPECT_HOLDS: HoldsJudge,
    EXPECT_STALE_REPORTED_WITHIN: StaleReportedWithinJudge,
    EXPECT_NO_RETAINED_COMMAND: NoRetainedCommandJudge,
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
