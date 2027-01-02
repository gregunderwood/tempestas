"""The committed sample site snapshot: made-up nodes and made-up readings, never a real site's.

A sandbox with no real snapshot to hand starts from it. Regenerate it after changing this file:
    uv run python -m tempestas_sim.sample_site ../../tools/sandbox/sample-site.jsonl.gz
"""

from __future__ import annotations

import gzip
import json
import math
import sys
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

SAMPLE_PATH = Path(__file__).resolve().parents[4] / "tools" / "sandbox" / "sample-site.jsonl.gz"
SAMPLE_NAMESPACE = uuid.UUID("6a3c6a52-2f0e-4c2a-9a59-1d1c6f1f2c01")

SCHEMA_VERSION = 2
# The newest migration whose shape these rows have; loading migrates them forward from there.
SCHEMA_MIGRATION = "AddStaleSensorPeriods1795905221325"
SOURCE_CONTROLLER = "sample-site"
HISTORY_DAYS = 14
HISTORY_TO = datetime(2026, 11, 28, 20, 0, tzinfo=UTC)
HISTORY_FROM = HISTORY_TO - timedelta(days=HISTORY_DAYS)
READING_INTERVAL = timedelta(minutes=15)
SAMPLE_INTERVAL_MS = 10_000
CONTRACT_MINOR = 4
AGENT_NAME = "agent-linux"
AGENT_VERSION = "1.2.0"
SCD4X_METRICS = ["temperature", "humidity", "co2"]
PROBE_METRICS = ["temperature"]
GREENHOUSE = "greenhouse"
PUMPHOUSE = "pumphouse"
TIMEZONE = "America/Vancouver"
MINUTES_PER_DAY = 1440
COLDEST_MINUTE_UTC = 13 * 60
LEVEL_CHANGED = "level-changed"

GREENHOUSE_RULES = {
    "enabledRoles": ["co2_generator"],
    "sensorPolicy": {"default": {"source": "mean", "maxAgeMs": 120000}},
    "daylight": {"start": "07:00", "end": "17:00"},
    "rules": {
        "co2_generator": {
            "kind": "co2-burner",
            "dayOffAtC": 28,
            "nightOnBelowC": 3,
            "co2OnPpm": 1400,
            "co2OffPpm": 1500,
            "onStale": "hold",
            "sensor": {"source": "node:north-pi"},
        },
        "exhaust_fan": {
            "kind": "thermostat",
            "mode": "cool",
            "onAtC": 30,
            "offAtC": 29.5,
            "onStale": "hold",
        },
    },
    "timezone": TIMEZONE,
}
PUMPHOUSE_RULES = {
    "enabledRoles": ["heater", "heat_tape"],
    "sensorPolicy": {"default": {"source": "min", "maxAgeMs": 120000}},
    "rules": {
        "heat_tape": {
            "kind": "thermostat",
            "mode": "heat",
            "onAtC": 4,
            "offAtC": 6,
            "onStale": "on",
        },
        "heater": {"kind": "thermostat", "mode": "heat", "onAtC": 2, "offAtC": 5, "onStale": "on"},
    },
    "timezone": TIMEZONE,
}

ZONES = [
    {"slug": GREENHOUSE, "display_name": "Greenhouse", "rules_config": GREENHOUSE_RULES},
    {"slug": PUMPHOUSE, "display_name": "Pumphouse", "rules_config": PUMPHOUSE_RULES},
]
NODES = [
    {
        "slug": "north-pi",
        "display_name": "North Pi",
        "location": "north end, by the door",
        "zone": GREENHOUSE,
        "pins": [5],
        "sensors": [{"sensorId": "scd4x-0", "kind": "scd4x", "metrics": SCD4X_METRICS}],
    },
    {
        "slug": "south-pi",
        "display_name": "South Pi",
        "location": "south end, under the canopy",
        "zone": GREENHOUSE,
        "pins": [21, 20, 26, 12],
        "sensors": [{"sensorId": "scd4x-0", "kind": "scd4x", "metrics": SCD4X_METRICS}],
    },
    {
        "slug": "shed-pi",
        "display_name": "Shed Pi",
        "location": "pumphouse wall",
        "zone": PUMPHOUSE,
        "pins": [5, 6],
        "sensors": [
            {"sensorId": "pipes", "kind": "ds18b20", "metrics": PROBE_METRICS},
            {"sensorId": "air", "kind": "ds18b20", "metrics": PROBE_METRICS},
        ],
    },
]
# Pin 12 on south-pi has no device, as a spare channel on a real board has none.
DEVICES = [
    {"node": "north-pi", "gpio": 5, "name": "CO2 Generator", "role": "co2_generator",
     "on_level": 0, "on_delay_duration": 300, "rules_enabled": True},
    {"node": "south-pi", "gpio": 21, "name": "HPS Lights", "role": "lights",
     "on_level": 0, "on_delay_duration": 900, "rules_enabled": False},
    {"node": "south-pi", "gpio": 20, "name": "Exhaust Fan", "role": "exhaust_fan",
     "on_level": 0, "on_delay_duration": 60, "rules_enabled": False},
    {"node": "south-pi", "gpio": 26, "name": "MH Light", "role": "lights",
     "on_level": 1, "on_delay_duration": 900, "rules_enabled": False},
    {"node": "shed-pi", "gpio": 5, "name": "Heater", "role": "heater",
     "on_level": 1, "on_delay_duration": 0, "rules_enabled": True},
    {"node": "shed-pi", "gpio": 6, "name": "Heat Tape", "role": "heat_tape",
     "on_level": 1, "on_delay_duration": 0, "rules_enabled": True},
]  # fmt: skip
# (device, hours after midnight UTC it ran, minutes it ran for), repeated every day.
DAILY_RUNS = [
    *(("CO2 Generator", 16 + hour, 20) for hour in range(6)),
    ("Heat Tape", 9, 120),
    ("Heater", 11, 45),
]


def make_id(*names: str) -> str:
    return str(uuid.uuid5(SAMPLE_NAMESPACE, "/".join(names)))


def format_time(moment: datetime) -> str:
    return moment.isoformat()


def build_header() -> dict:
    return {
        "kind": "header",
        "schemaVersion": SCHEMA_VERSION,
        "sourceController": SOURCE_CONTROLLER,
        "serverVersion": None,
        "schemaMigration": SCHEMA_MIGRATION,
        "takenAt": format_time(HISTORY_TO),
        "historyDays": HISTORY_DAYS,
        "historyFrom": format_time(HISTORY_FROM),
        "historyTo": format_time(HISTORY_TO),
    }


def build_zone_rows() -> Iterator[dict]:
    for zone in ZONES:
        yield {
            "id": make_id("zone", zone["slug"]),
            "slug": zone["slug"],
            "display_name": zone["display_name"],
            "rules_config": zone["rules_config"],
            "created_at": format_time(HISTORY_FROM),
            "updated_at": format_time(HISTORY_FROM),
        }


def build_node_rows() -> Iterator[dict]:
    for node in NODES:
        yield {
            "id": make_id("node", node["slug"]),
            "slug": node["slug"],
            "display_name": node["display_name"],
            "location": node["location"],
            "kind": "rpi",
            "status": "admitted",
            "capabilities": build_capabilities(node),
            "agent_name": AGENT_NAME,
            "agent_version": AGENT_VERSION,
            "boot_id": f"boot-sample-{node['slug']}",
            "online": True,
            "last_seen_at": format_time(HISTORY_TO),
            "zone_id": make_id("zone", node["zone"]),
            "created_at": format_time(HISTORY_FROM),
            "updated_at": format_time(HISTORY_TO),
        }


def build_capabilities(node: dict) -> dict:
    return {
        "contractVersion": 1,
        "contractMinor": CONTRACT_MINOR,
        "sensors": [
            {**sensor, "sampleIntervalMs": SAMPLE_INTERVAL_MS} for sensor in node["sensors"]
        ],
        "hasRtc": True,
        "gpio": {"pins": node["pins"], "supportsReadback": True},
    }


def find_node(slug: str) -> dict:
    return next(node for node in NODES if node["slug"] == slug)


def build_device_rows() -> Iterator[dict]:
    for device in DEVICES:
        yield {
            "id": make_id("device", device["name"]),
            "node_id": make_id("node", device["node"]),
            "zone_id": make_id("zone", find_node(device["node"])["zone"]),
            "name": device["name"],
            "description": None,
            "gpio": device["gpio"],
            "on_delay_duration": device["on_delay_duration"],
            "on_at": None,
            "off_at": None,
            "on_level": device["on_level"],
            "rules_enabled": device["rules_enabled"],
            "role": device["role"],
            "input_btu_per_hour": None,
            "created_at": format_time(HISTORY_FROM),
            "updated_at": format_time(HISTORY_FROM),
        }


def list_reading_times() -> Iterator[datetime]:
    moment = HISTORY_FROM + READING_INTERVAL
    while moment <= HISTORY_TO:
        yield moment
        moment += READING_INTERVAL


def calculate_daily_swing(moment: datetime) -> float:
    """-1 at the coldest minute of the day, +1 twelve hours later."""
    minute_of_day = moment.hour * 60 + moment.minute
    return -math.cos((minute_of_day - COLDEST_MINUTE_UTC) / MINUTES_PER_DAY * 2 * math.pi)


def is_burner_hour(moment: datetime) -> bool:
    return 16 <= moment.hour < 22


def build_greenhouse_values(moment: datetime, co2_offset_ppm: int, temp_offset_c: float) -> dict:
    swing = calculate_daily_swing(moment)
    co2_ppm = 1450 if is_burner_hour(moment) else 520 + round(80 * swing)
    return {
        "temperature": round(17.0 + 6.0 * swing + temp_offset_c, 2),
        "humidity": round(62.0 - 12.0 * swing, 1),
        "co2": co2_ppm + co2_offset_ppm,
    }


def build_pumphouse_values(moment: datetime, temp_offset_c: float) -> dict:
    swing = calculate_daily_swing(moment)
    return {
        "temperature": round(5.0 + 1.5 * swing + temp_offset_c, 2),
        "humidity": None,
        "co2": None,
    }


SENSOR_VALUES = {
    ("north-pi", "scd4x-0"): lambda moment: build_greenhouse_values(moment, 40, 0.0),
    ("south-pi", "scd4x-0"): lambda moment: build_greenhouse_values(moment, -40, 1.5),
    ("shed-pi", "pipes"): lambda moment: build_pumphouse_values(moment, -0.8),
    ("shed-pi", "air"): lambda moment: build_pumphouse_values(moment, 0.0),
}


def build_reading_rows() -> Iterator[dict]:
    for node in NODES:
        for sequence, moment in enumerate(list_reading_times(), start=1):
            for sensor in node["sensors"]:
                values = SENSOR_VALUES[(node["slug"], sensor["sensorId"])](moment)
                yield {
                    "id": make_id("reading", node["slug"], sensor["sensorId"], str(sequence)),
                    "node_id": make_id("node", node["slug"]),
                    "sensor_id": sensor["sensorId"],
                    **values,
                    "node_seq": sequence,
                    "boot_id": f"boot-sample-{node['slug']}",
                    "node_ts": format_time(moment),
                    "created_at": format_time(moment),
                }


def find_device(name: str) -> dict:
    return next(device for device in DEVICES if device["name"] == name)


def build_transition_rows() -> Iterator[dict]:
    runs = sorted(
        (start, device_name, start + timedelta(minutes=minutes))
        for day in range(HISTORY_DAYS)
        for device_name, hour, minutes in DAILY_RUNS
        if (start := HISTORY_FROM.replace(hour=0) + timedelta(days=day, hours=hour)) > HISTORY_FROM
    )
    for started_at, device_name, stopped_at in runs:
        if stopped_at > HISTORY_TO:
            continue
        yield build_transition_row(device_name, started_at, is_running=True)
        yield build_transition_row(device_name, stopped_at, is_running=False)


def build_transition_row(device_name: str, moment: datetime, is_running: bool) -> dict:
    device = find_device(device_name)
    level = device["on_level"] if is_running else 1 - device["on_level"]
    return {
        "id": make_id("transition", device_name, format_time(moment)),
        "node_id": device["node"],
        "pin": device["gpio"],
        "level": level,
        "known": True,
        "energised": is_running,
        "device_id": make_id("device", device_name),
        "role": device["role"],
        "reason": LEVEL_CHANGED,
        "observed_at": format_time(moment),
        "recorded_at": format_time(moment),
    }


TABLE_ROWS = [
    ("zones", build_zone_rows),
    ("nodes", build_node_rows),
    ("devices", build_device_rows),
    ("sensor_readings", build_reading_rows),
    ("pin_transitions", build_transition_rows),
]


def build_sample_lines() -> Iterator[str]:
    yield json.dumps(build_header())
    row_counts: dict[str, int] = {}
    for table, build_rows in TABLE_ROWS:
        row_counts[table] = 0
        for row in build_rows():
            row_counts[table] += 1
            yield json.dumps({"kind": "row", "table": table, "row": row})
    yield json.dumps({"kind": "end", "rowCounts": row_counts, "durationMs": 0})


def write_sample(path: Path) -> None:
    # mtime 0 and no file name, so the same rows always make the same bytes.
    with (
        path.open("wb") as raw_file,
        gzip.GzipFile(filename="", mode="wb", fileobj=raw_file, mtime=0) as gzip_file,
    ):
        for line in build_sample_lines():
            gzip_file.write(f"{line}\n".encode())


def main(command_line: list[str] | None = None) -> int:
    arguments = sys.argv[1:] if command_line is None else command_line
    path = Path(arguments[0]) if arguments else SAMPLE_PATH
    write_sample(path)
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
