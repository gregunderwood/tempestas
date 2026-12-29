"""A snapshot's recorded readings, played back at their own times: tools/sandbox/README.md."""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, time, timedelta, tzinfo
from itertools import pairwise
from pathlib import Path
from statistics import median

from .site_snapshot import SiteSnapshot, SnapshotError, iter_snapshot_lines

RECORDED_READINGS_TABLE = "sensor_readings"
# One usual interval plus jitter room: any longer and a short site gap never trips a stale hold.
GAP_AFTER_USUAL_INTERVALS = 1.5
NIGHT_STARTS_AT = time(18, 0)
NIGHT_ENDS_AT = time(8, 0)


@dataclass(frozen=True)
class RecordedReading:
    recorded_at: datetime
    temperature_c: float | None
    humidity_pct: float | None
    co2_ppm: float | None


@dataclass(frozen=True)
class Night:
    start: datetime
    end: datetime
    coldest_c: float
    coldest_position: str


class Recording:
    """One sensor's readings in time order, read at any moment as the newest that is not too old."""

    def __init__(self, readings: list[RecordedReading]) -> None:
        self.readings = sorted(readings, key=lambda reading: reading.recorded_at)
        self.times = [reading.recorded_at for reading in self.readings]
        self.gap_after = calculate_gap_after(self.times)

    def read_at(self, moment: datetime) -> RecordedReading | None:
        index = bisect_right(self.times, moment) - 1
        if index < 0:
            return None
        reading = self.readings[index]
        if moment - reading.recorded_at > self.gap_after:
            return None
        return reading


@dataclass(frozen=True)
class Replay:
    recordings: dict[str, Recording]
    night: Night

    def read(self, position: str, moment: datetime) -> RecordedReading | None:
        recording = self.recordings.get(position)
        return recording.read_at(moment) if recording else None


def calculate_gap_after(times: list[datetime]) -> timedelta:
    intervals = [later - earlier for earlier, later in pairwise(times) if later > earlier]
    if not intervals:
        return timedelta(0)
    return median(intervals) * GAP_AFTER_USUAL_INTERVALS


def read_recordings(
    path: Path, positions_by_recorded_sensor: dict[tuple[str, str], str]
) -> dict[str, Recording]:
    """Streamed rather than kept by the snapshot reader, which only a replay needs."""
    readings_by_position: dict[str, list[RecordedReading]] = defaultdict(list)
    for line in iter_snapshot_lines(path):
        if line.get("table") != RECORDED_READINGS_TABLE:
            continue
        row = line["row"]
        position = positions_by_recorded_sensor.get((row["node_id"], row["sensor_id"]))
        if position is not None:
            readings_by_position[position].append(read_recorded_reading(row))
    return {position: Recording(readings) for position, readings in readings_by_position.items()}


def read_recorded_reading(row: dict) -> RecordedReading:
    return RecordedReading(
        recorded_at=datetime.fromisoformat(row["created_at"]),
        temperature_c=read_what_the_sensor_said(row, "temperature"),
        humidity_pct=read_what_the_sensor_said(row, "humidity"),
        co2_ppm=read_what_the_sensor_said(row, "co2"),
    )


def read_what_the_sensor_said(row: dict, metric: str) -> float | None:
    """The raw value where the row kept one: ingest adds the site's calibration to the replay."""
    raw = row.get(f"raw_{metric}")
    return raw if raw is not None else row.get(metric)


def find_coldest_night(
    snapshot: SiteSnapshot, recordings: dict[str, Recording], local_zone: tzinfo
) -> Night:
    """The whole night in the snapshot's history that holds its lowest recorded temperature."""
    history_from, history_to = read_history_window(snapshot)
    coldest: Night | None = None
    for position, reading in iter_temperature_readings(recordings):
        night_start = find_night_start(reading.recorded_at, local_zone)
        if night_start is None or not is_within(night_start, history_from, history_to):
            continue
        if is_colder(reading, night_start, coldest):
            coldest = build_night(night_start, reading, position)
    if coldest is None:
        raise SnapshotError("the snapshot records no temperature in any whole night to replay")
    return coldest


def find_night_holding(
    moment: datetime,
    snapshot: SiteSnapshot,
    recordings: dict[str, Recording],
    local_zone: tzinfo,
) -> Night:
    """The whole night in the snapshot's history that a chosen start falls in."""
    history_from, history_to = read_history_window(snapshot)
    night_start = find_night_start(moment, local_zone)
    if night_start is None or not is_within(night_start, history_from, history_to):
        raise SnapshotError(
            f"start {moment.isoformat()} is in no whole night (18:00 to 08:00) between"
            f" {history_from.isoformat()} and {history_to.isoformat()}"
        )
    night_end = find_night_end(night_start)
    coldest: Night | None = None
    for position, reading in iter_temperature_readings(recordings):
        if night_start <= reading.recorded_at < night_end and is_colder(
            reading, night_start, coldest
        ):
            coldest = build_night(night_start, reading, position)
    if coldest is None:
        raise SnapshotError(f"the snapshot records no temperature in the night of {night_start}")
    return coldest


def read_history_window(snapshot: SiteSnapshot) -> tuple[datetime, datetime]:
    return (
        datetime.fromisoformat(snapshot.header["historyFrom"]),
        datetime.fromisoformat(snapshot.header["historyTo"]),
    )


def iter_temperature_readings(
    recordings: dict[str, Recording],
) -> Iterator[tuple[str, RecordedReading]]:
    for position, recording in recordings.items():
        for reading in recording.readings:
            if reading.temperature_c is not None:
                yield position, reading


def build_night(night_start: datetime, coldest_reading: RecordedReading, position: str) -> Night:
    return Night(
        start=night_start,
        end=find_night_end(night_start),
        coldest_c=coldest_reading.temperature_c,
        coldest_position=position,
    )


def find_night_start(moment: datetime, local_zone: tzinfo) -> datetime | None:
    local = moment.astimezone(local_zone)
    if local.time() >= NIGHT_STARTS_AT:
        return datetime.combine(local.date(), NIGHT_STARTS_AT, tzinfo=local_zone)
    if local.time() < NIGHT_ENDS_AT:
        evening = local.date() - timedelta(days=1)
        return datetime.combine(evening, NIGHT_STARTS_AT, tzinfo=local_zone)
    return None


def find_night_end(night_start: datetime) -> datetime:
    morning = night_start.date() + timedelta(days=1)
    return datetime.combine(morning, NIGHT_ENDS_AT, tzinfo=night_start.tzinfo)


def is_within(night_start: datetime, history_from: datetime, history_to: datetime) -> bool:
    return history_from <= night_start and find_night_end(night_start) <= history_to


def is_colder(reading: RecordedReading, night_start: datetime, coldest: Night | None) -> bool:
    if coldest is None or reading.temperature_c < coldest.coldest_c:
        return True
    return reading.temperature_c == coldest.coldest_c and night_start < coldest.start
