"""Wall-clock time: the host's, or in a virtual environment its world's, as its server reads."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .config import AgentConfig, refuse_a_virtual_clock_in_production
from .instants import parse_instant
from .world_client import WorldClient, WorldUnreachable

log = logging.getLogger("tempestas.agent")

# Often enough that a jump reaches command judging within a few seconds of the world making it.
FOLLOW_INTERVAL_S = 5.0

WallClock = Callable[[], datetime]


def read_system_time() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class WorldClockReading:
    world_time: datetime
    speed: float


def parse_world_clock_reading(body: dict) -> WorldClockReading:
    world_time_text = body.get("sim_time") if isinstance(body, dict) else None
    world_time = parse_instant(world_time_text) if isinstance(world_time_text, str) else None
    if world_time is None:
        raise WorldUnreachable(f"the world's clock has no readable sim_time: {world_time_text!r}")
    speed = body.get("speed")
    if not is_positive_speed(speed):
        raise WorldUnreachable(f"the world's clock has no positive speed: {speed!r}")
    return WorldClockReading(world_time, float(speed))


def is_positive_speed(speed) -> bool:
    is_number = isinstance(speed, int | float) and not isinstance(speed, bool)
    return is_number and 0 < speed < float("inf")


class VirtualEnvironmentClock:
    """Follows the world's clock, so a reading, the rule judging it and its command all agree."""

    def __init__(
        self,
        read_world_clock: Callable[[], WorldClockReading],
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._read_world_clock = read_world_clock
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self._is_world_unreachable = False
        self._latest_returned: datetime | None = None
        self._stop_following = threading.Event()
        # Raises when the world does not answer: a virtual agent never starts on the host's time.
        self._anchor_at(read_world_clock())

    def __call__(self) -> datetime:
        with self._lock:
            elapsed_s = (self._monotonic() - self._anchor_monotonic) * self._speed
            followed = self._anchor_time + timedelta(seconds=elapsed_s)
            # A later reading can land a few milliseconds behind the extrapolation; never run back.
            if self._latest_returned is None or followed > self._latest_returned:
                self._latest_returned = followed
            return self._latest_returned

    def refresh(self) -> None:
        try:
            reading = self._read_world_clock()
        # Broad on purpose: anything escaping here would end the follower thread for good.
        except Exception as error:
            self._note_world_unreachable(error)
            return
        self._anchor_at(reading)
        self._note_world_reachable()

    def follow_in_background(self, interval_s: float = FOLLOW_INTERVAL_S) -> threading.Thread:
        thread = threading.Thread(
            target=self._follow, args=(interval_s,), name="world-clock", daemon=True
        )
        thread.start()
        return thread

    def stop_following(self) -> None:
        self._stop_following.set()

    def _follow(self, interval_s: float) -> None:
        while not self._stop_following.wait(interval_s):
            self.refresh()

    def _anchor_at(self, reading: WorldClockReading) -> None:
        with self._lock:
            self._anchor_time = reading.world_time.astimezone(UTC)
            self._anchor_monotonic = self._monotonic()
            self._speed = reading.speed

    def _note_world_reachable(self) -> None:
        if self._is_world_unreachable:
            self._is_world_unreachable = False
            log.info("the world answers again; following its clock")

    def _note_world_unreachable(self, error: Exception) -> None:
        if not self._is_world_unreachable:
            self._is_world_unreachable = True
            log.warning(
                "cannot read the world's clock (%s); carrying on from its last reading", error
            )


def build_wall_clock(
    config: AgentConfig,
    open_world: Callable[[str], WorldClient] = WorldClient,
) -> WallClock:
    """The host's clock, unless a virtual environment names the world whose clock it follows."""
    if not config.clock_url:
        return read_system_time
    # Checked again here, as load() checked it: a config built any other way must not slip past.
    refuse_a_virtual_clock_in_production(config.environment, config.clock_url)
    world = open_world(config.clock_url)
    clock = VirtualEnvironmentClock(lambda: parse_world_clock_reading(world.read_clock()))
    clock.follow_in_background()
    log.info(
        'virtual environment "%s" follows the world\'s clock at %s: it reads %s',
        config.environment,
        config.clock_url,
        clock().isoformat(),
    )
    return clock
