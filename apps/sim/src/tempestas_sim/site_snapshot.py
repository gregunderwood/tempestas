"""Reading a site snapshot; the format is in docs/Infrastructure/Site Snapshots.md."""

from __future__ import annotations

import gzip
import json
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

# The first format called the controller a box.
SOURCE_KEY_BY_SCHEMA_VERSION = {1: "sourceBox", 2: "sourceController"}
GZIP_SUFFIX = ".gz"


class SnapshotError(ValueError):
    """A snapshot this checkout cannot build a virtual environment from."""


@dataclass(frozen=True)
class LatestReading:
    created_at: datetime
    temperature_c: float | None
    humidity_pct: float | None
    co2_ppm: float | None


@dataclass
class SiteSnapshot:
    header: dict
    zones: list[dict] = field(default_factory=list)
    nodes: list[dict] = field(default_factory=list)
    devices: list[dict] = field(default_factory=list)
    # Keyed by the node's database id and the sensor's id, as the readings table keys them.
    latest_readings: dict[tuple[str, str], LatestReading] = field(default_factory=dict)

    @property
    def source_controller(self) -> str:
        return self.header[SOURCE_KEY_BY_SCHEMA_VERSION[self.header["schemaVersion"]]]

    def find_zone_slug(self, zone_id: str | None) -> str | None:
        return next((zone["slug"] for zone in self.zones if zone["id"] == zone_id), None)


def read_site_snapshot(path: str | Path) -> SiteSnapshot:
    lines = iter_snapshot_lines(Path(path))
    snapshot = SiteSnapshot(header=read_header(next(lines, None)))
    for line in lines:
        if line["kind"] == "end":
            return snapshot
        add_row(snapshot, line["table"], line["row"])
    raise SnapshotError(f"{path} has no end line, so it was cut short")


def iter_snapshot_lines(path: Path) -> Iterator[dict]:
    opener = gzip.open if path.suffix == GZIP_SUFFIX else open
    with opener(path, "rt", encoding="utf-8") as snapshot_file:
        for text in snapshot_file:
            if text.strip():
                yield json.loads(text)


def read_header(line: dict | None) -> dict:
    if line is None or line.get("kind") != "header":
        raise SnapshotError("a snapshot starts with its header line")
    if line.get("schemaVersion") not in SOURCE_KEY_BY_SCHEMA_VERSION:
        raise SnapshotError(
            f"snapshot format {line.get('schemaVersion')!r} is not one this checkout reads "
            f"(it reads {' and '.join(map(str, SOURCE_KEY_BY_SCHEMA_VERSION))})"
        )
    return line


def add_row(snapshot: SiteSnapshot, table: str, row: dict) -> None:
    if table == "zones":
        snapshot.zones.append(row)
    elif table == "nodes":
        snapshot.nodes.append(row)
    elif table == "devices":
        snapshot.devices.append(row)
    elif table == "sensor_readings":
        keep_if_newest(snapshot.latest_readings, row)


def keep_if_newest(latest_readings: dict[tuple[str, str], LatestReading], row: dict) -> None:
    key = (row["node_id"], row["sensor_id"])
    reading = LatestReading(
        created_at=datetime.fromisoformat(row["created_at"]),
        temperature_c=row.get("temperature"),
        humidity_pct=row.get("humidity"),
        co2_ppm=row.get("co2"),
    )
    current = latest_readings.get(key)
    if current is None or reading.created_at > current.created_at:
        latest_readings[key] = reading
