#!/usr/bin/env python3
"""Drive the sandbox by hand with the real contract: a heartbeat to bind, then a fenced gpio/set.

A diagnostic, not a second brain: it never runs a rule and never decides anything.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import paho.mqtt.client as mqtt

ROOT = "tempestas/v1"
COMMAND_LIFETIME_SECONDS = 30
# The node binds on the heartbeat it just received, and judges the command against that binding.
BIND_SETTLE_SECONDS = 0.5
DELIVERY_SETTLE_SECONDS = 1.0
USAGE_ERROR = 2
DEFAULT_ENVIRONMENT = "sandbox"
# The rule environment.sh applies, so ctl.py never reads a directory up.sh would refuse to make.
ENVIRONMENT_NAME_PATTERN = re.compile(r"[a-z][a-z0-9-]{0,31}")
REAL_ENVIRONMENT = "production"
# up.sh generates a password per identity and run, so this tool can never hold a real one.
RUNS_DIR = Path(__file__).resolve().parent / "run"


def now_iso(offset_seconds: float = 0.0) -> str:
    moment = datetime.now(UTC) + timedelta(seconds=offset_seconds)
    return moment.isoformat().replace("+00:00", "Z")


def is_virtual_environment_name(name: str) -> bool:
    return ENVIRONMENT_NAME_PATTERN.fullmatch(name) is not None and name != REAL_ENVIRONMENT


def read_virtual_environment_name(name: str) -> str:
    if not is_virtual_environment_name(name):
        raise argparse.ArgumentTypeError(
            f'"{name}" cannot name a virtual environment: use lowercase letters, digits '
            "and hyphens, starting with a letter, at most 32 characters, and never production."
        )
    return name


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="ctl")
    parser.add_argument("node")
    parser.add_argument("--pin", type=int, action="append", default=[])
    parser.add_argument("--level", type=int, action="append", default=[])
    parser.add_argument("--controller", default="sandbox-ctl")
    parser.add_argument("--epoch", type=int, default=1)
    parser.add_argument(
        "--name",
        type=read_virtual_environment_name,
        default=os.environ.get("TEMPESTAS_ENVIRONMENT", DEFAULT_ENVIRONMENT),
        help="the virtual environment whose broker and passwords to use",
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, help="default: the broker port up.sh recorded")
    parser.add_argument("--user", default="tempestas-server")
    parser.add_argument("--password", help="default: the password up.sh wrote for --user")
    parser.add_argument("--heartbeat-only", action="store_true")
    return parser.parse_args()


def is_recorded_environment_needed(arguments: argparse.Namespace) -> bool:
    return arguments.port is None or arguments.password is None


def is_environment_recorded(environment: str) -> bool:
    return (RUNS_DIR / environment / "environment.state").is_file()


def read_sandbox_password(environment: str, user: str) -> str:
    return (RUNS_DIR / environment / "credentials" / user).read_text().strip()


def read_recorded_broker_port(environment: str) -> int:
    state = (RUNS_DIR / environment / "environment.state").read_text()
    recorded = dict(line.split("=", 1) for line in state.splitlines() if "=" in line)
    return int(recorded["BROKER_PORT"])


def connect(arguments: argparse.Namespace) -> mqtt.Client:
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"ctl-{uuid.uuid4().hex[:8]}")
    password = arguments.password or read_sandbox_password(arguments.name, arguments.user)
    port = arguments.port or read_recorded_broker_port(arguments.name)
    client.username_pw_set(arguments.user, password)
    client.connect(arguments.host, port, keepalive=30)
    client.loop_start()
    return client


def publish(client: mqtt.Client, topic: str, payload: dict) -> None:
    client.publish(topic, json.dumps(payload), qos=1).wait_for_publish()


def send_heartbeat(client: mqtt.Client, arguments: argparse.Namespace) -> None:
    heartbeat = {
        "schema": "heartbeat/1",
        "ts": now_iso(),
        "controller": arguments.controller,
        "epoch": arguments.epoch,
    }
    publish(client, f"{ROOT}/node/{arguments.node}/control/heartbeat", heartbeat)
    print(f"heartbeat -> {arguments.node} as {arguments.controller} epoch {arguments.epoch}")


def send_gpio_set(client: mqtt.Client, arguments: argparse.Namespace) -> None:
    command = {
        "schema": "gpioSet/1",
        "id": str(uuid.uuid4()),
        "ts": now_iso(),
        "issuedBy": arguments.controller,
        "epoch": arguments.epoch,
        "expiresAt": now_iso(COMMAND_LIFETIME_SECONDS),
        "lines": [
            {"pin": pin, "level": level}
            for pin, level in zip(arguments.pin, arguments.level, strict=False)
        ],
    }
    publish(client, f"{ROOT}/node/{arguments.node}/gpio/set", command)
    print(f"gpio/set  -> {arguments.node} {command['lines']}")


def main() -> int:
    arguments = parse_arguments()
    if len(arguments.pin) != len(arguments.level) and not arguments.heartbeat_only:
        print("each --pin needs a --level", file=sys.stderr)
        return USAGE_ERROR
    if is_recorded_environment_needed(arguments) and not is_environment_recorded(arguments.name):
        print(f"{arguments.name} is not up (see tools/sandbox/status.sh)", file=sys.stderr)
        return USAGE_ERROR

    client = connect(arguments)
    send_heartbeat(client, arguments)
    if not arguments.heartbeat_only:
        time.sleep(BIND_SETTLE_SECONDS)
        send_gpio_set(client, arguments)

    time.sleep(DELIVERY_SETTLE_SECONDS)
    client.loop_stop()
    client.disconnect()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
