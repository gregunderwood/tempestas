"""Write a virtual MicroPython node's settings, credentials and world wiring from its sandbox agent config.

The config is the one tools/sandbox/up.sh plans from a site snapshot for every node. Nothing written here is
ever deployed: settings.py and credentials.py go onto the virtual board's flash, as a USB deploy puts a
node's own onto a board's, and the wiring is read only by the stand-ins.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tomllib
from pathlib import Path
from urllib.parse import urlparse

PRODUCTION_ENVIRONMENT = "production"
ENVIRONMENT_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
MICROPYTHON_NODE_KIND = "pico"
BOARD = "pico_w"
# braize's bus; a site snapshot records sensors, not the pin their bus is on.
ONE_WIRE_PIN = 16
KEEPALIVE_SECONDS = 60
DEFAULT_BROKER_PORT = 1883
DS18B20_FAMILY_CODE = 0x28
ROM_SERIAL_BYTES = 6
EXIT_REFUSED = 2
SETTINGS_FILE = "settings.py"
CREDENTIALS_FILE = "credentials.py"
WIRING_FILE = "wiring.json"
OWNER_ONLY = 0o600


class NodeConfigError(Exception):
    pass


def is_virtual_environment_name(name: str) -> bool:
    return bool(ENVIRONMENT_NAME_PATTERN.match(name)) and name != PRODUCTION_ENVIRONMENT


def read_agent_config(path: Path) -> dict:
    config = tomllib.loads(path.read_text())
    if config.get("kind") != MICROPYTHON_NODE_KIND:
        raise NodeConfigError(f"{config.get('node_id')!r} is a {config.get('kind')!r} node, not a pico")
    if not is_virtual_environment_name(config.get("environment", PRODUCTION_ENVIRONMENT)):
        raise NodeConfigError(f"{config.get('environment')!r} is not a virtual environment's name")
    return config


def build_probe_linux_id(node_id: str, sensor_id: str) -> str:
    """A made-up ROM, the same on every run, in the kernel's form that settings.PROBES pins."""
    serial = hashlib.sha256(f"{node_id}/{sensor_id}".encode()).hexdigest()[: ROM_SERIAL_BYTES * 2]
    return f"{DS18B20_FAMILY_CODE:02x}-{serial}"


def list_probes(config: dict) -> list[dict]:
    return [
        {
            "linux_id": build_probe_linux_id(config["node_id"], sensor["sensor_id"]),
            "sensor_id": sensor["sensor_id"],
            "position": sensor["position"],
        }
        for sensor in config["world"]["sensors"]
    ]


def render_settings(config: dict) -> str:
    broker = urlparse(config["mqtt"]["url"])
    lines = config["gpio"]["lines"]
    failsafe_levels = {int(pin): int(level) for pin, level in config["gpio"]["failsafe"].items()}
    probes = {probe["linux_id"]: probe["sensor_id"] for probe in list_probes(config)}
    return "\n".join(
        [
            f'"""The virtual {config["node_id"]}, from write_virtual_node.py: never deployed to a board."""',
            "",
            f"NODE_ID = {json.dumps(config['node_id'])}",
            f"NODE_KIND = {json.dumps(MICROPYTHON_NODE_KIND)}",
            f"ENVIRONMENT = {json.dumps(config['environment'])}",
            f"BOARD = {json.dumps(BOARD)}",
            "",
            f"BROKER_HOST = {json.dumps(broker.hostname)}",
            f"BROKER_PORT = {broker.port or DEFAULT_BROKER_PORT}",
            f"KEEPALIVE_SECONDS = {KEEPALIVE_SECONDS}",
            "",
            f"DEADMAN_SECONDS = {round(config['deadman_s'])}",
            f"SAMPLE_INTERVAL_SECONDS = {round(config['sensor']['sample_interval_s'])}",
            "",
            f"ONE_WIRE_PIN = {ONE_WIRE_PIN}",
            f"PROBES = {json.dumps(probes)}",
            "",
            f"RELAY_LINES = {tuple(int(pin) for pin in lines)!r}",
            f"FAILSAFE_LEVELS = {failsafe_levels!r}",
            "",
        ]
    )


def render_credentials(config: dict, broker_password: str) -> str:
    return "\n".join(
        [
            '"""A virtual node\'s own broker login, fresh on every sandbox run; it has no Wi-Fi to join."""',
            "",
            'WIFI_SSID = "virtual-wifi"',
            'WIFI_PASSWORD = "virtual-wifi"',
            f"MQTT_USERNAME = {json.dumps(config['node_id'])}",
            f"MQTT_PASSWORD = {json.dumps(broker_password)}",
            "",
        ]
    )


def render_wiring(config: dict) -> str:
    wiring = {
        "nodeId": config["node_id"],
        "worldUrl": config["world"]["url"],
        "probes": {probe["linux_id"]: probe["position"] for probe in list_probes(config)},
    }
    return json.dumps(wiring, indent=2) + "\n"


def write_owner_only(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, OWNER_ONLY)
    with os.fdopen(descriptor, "w") as file:
        file.write(text)


def write_virtual_node(config: dict, broker_password: str, node_config: Path, wiring: Path) -> None:
    write_owner_only(node_config / SETTINGS_FILE, render_settings(config))
    write_owner_only(node_config / CREDENTIALS_FILE, render_credentials(config, broker_password))
    write_owner_only(wiring / WIRING_FILE, render_wiring(config))


def parse_arguments(command_line: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("agent_config", type=Path)
    parser.add_argument("--password-file", type=Path, required=True)
    parser.add_argument(
        "--node-config", type=Path, required=True, help="where settings.py and credentials.py go"
    )
    parser.add_argument("--wiring", type=Path, required=True, help="where the stand-ins' wiring.json goes")
    return parser.parse_args(command_line)


def main(command_line: list[str] | None = None) -> int:
    arguments = parse_arguments(command_line)
    try:
        config = read_agent_config(arguments.agent_config)
    except NodeConfigError as error:
        print(f"cannot run {arguments.agent_config} as a virtual board: {error}", file=sys.stderr)
        return EXIT_REFUSED
    broker_password = arguments.password_file.read_text().strip()
    write_virtual_node(config, broker_password, arguments.node_config, arguments.wiring)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
