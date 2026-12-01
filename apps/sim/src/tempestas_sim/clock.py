"""Sim time, kept apart from the world so the world is told how long passed and never asks."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta, timezone

MINUTES_PER_HOUR = 60
SECONDS_PER_MINUTE = 60.0


class SimClock:
    def __init__(self, start: datetime, speed: float = 1.0, monotonic=time.monotonic) -> None:
        if start.tzinfo is None:
            raise ValueError("sim clock needs an aware datetime; naive time is how DST bugs start")
        # Aware arithmetic in a zone is wall-clock arithmetic, which loses or gains an hour at DST.
        self._start = start.astimezone(UTC)
        self._speed = speed
        self._monotonic = monotonic
        self._anchor = monotonic()

    @property
    def speed(self) -> float:
        return self._speed

    def set_speed(self, speed: float) -> None:
        refuse_a_non_positive_speed(speed)
        self._reanchor(self.now())
        self._speed = speed

    def jump(self, minutes: float) -> None:
        refuse_a_backward_jump(minutes)
        self._reanchor(self.now() + timedelta(minutes=minutes))

    def adjust(self, *, speed: float | None = None, jump_minutes: float | None = None) -> None:
        """Applies both or neither, so a refused request leaves the clock as it was."""
        if speed is not None:
            refuse_a_non_positive_speed(speed)
        if jump_minutes is not None:
            refuse_a_backward_jump(jump_minutes)
        if speed is not None:
            self.set_speed(speed)
        if jump_minutes is not None:
            self.jump(jump_minutes)

    def _reanchor(self, start: datetime) -> None:
        self._start = start.astimezone(UTC)
        self._anchor = self._monotonic()

    def now(self) -> datetime:
        elapsed_seconds = (self._monotonic() - self._anchor) * self._speed
        return self._start + timedelta(seconds=elapsed_seconds)

    def minute_of_day(self, zone: timezone | None = None) -> float:
        local = self.now().astimezone(zone) if zone else self.now()
        return local.hour * MINUTES_PER_HOUR + local.minute + local.second / SECONDS_PER_MINUTE


def refuse_a_non_positive_speed(speed: float) -> None:
    if speed <= 0:
        raise ValueError("speed must be positive")


def refuse_a_backward_jump(minutes: float) -> None:
    if minutes < 0:
        raise ValueError("a jump only goes forward: no clock following this one may run back")
