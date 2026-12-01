"""A virtual board runs the files a USB deploy copies, unchanged, with stand-ins only for the chip."""

import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from test_agent_files import DEVICE_DIRECTORY, read_file_list

APP_DIRECTORY = Path(__file__).resolve().parents[1]
VIRTUAL_DIRECTORY = APP_DIRECTORY / "virtual"
STAND_IN_DIRECTORY = VIRTUAL_DIRECTORY / "stand_ins"
IMAGE = "tempestas-micropython-unix:1.21.0"
RESET_EXIT_CODE = 75
BOARD_FILE = "pico_w.py"
NODE_ID = "braize"
WORLD_TEMPERATURE_CELSIUS = -3.25
WORLD_TIME = "2026-11-30T20:15:00.250000+00:00"
WORLD_EPOCH_SECONDS = 1796069700
AGENT_CONFIG = """
node_id = "braize"
kind = "pico"
environment = "sandbox"
deadman_s = 30.0

[mqtt]
url = "mqtt://127.0.0.1:1883"

[sensor]
kind = "world"
sample_interval_s = 10.0

[world]
url = "http://127.0.0.1:7100"
sensors = [{ sensor_id = "air", kind = "ds18b20", position = "crawlspace-air", metrics = ["temperature"] }]

[gpio]
lines = [20, 18]

[gpio.failsafe]
20 = 1
18 = 1
"""


def write_agent_config(directory, text=AGENT_CONFIG):
    path = directory / "agent-braize.toml"
    path.write_text(text)
    return path


def write_virtual_node(directory, agent_config):
    password_file = directory / "password"
    password_file.write_text("sandbox-made-up\n")
    return subprocess.run(
        [
            sys.executable,
            str(VIRTUAL_DIRECTORY / "write_virtual_node.py"),
            str(agent_config),
            "--password-file",
            str(password_file),
            "--node-config",
            str(directory / "node-config"),
            "--wiring",
            str(directory / "wiring"),
        ],
        capture_output=True,
        text=True,
    )


def stage_virtual_flash(directory, agent_config_text=AGENT_CONFIG):
    assert write_virtual_node(directory, write_agent_config(directory, agent_config_text)).returncode == 0
    flash = directory / "flash"
    subprocess.run(
        [str(VIRTUAL_DIRECTORY / "stage-flash.sh"), str(flash), str(directory / "node-config")], check=True
    )
    return flash


def list_files_under(directory):
    return sorted(str(path.relative_to(directory)) for path in directory.rglob("*") if path.is_file())


def read_settings(node_config):
    settings = {}
    exec((node_config / "settings.py").read_text(), settings)
    return settings


def test_the_flash_holds_exactly_what_a_usb_deploy_copies(tmp_path):
    flash = stage_virtual_flash(tmp_path)
    slot = read_file_list("MICROPYTHON_AGENT_CODE")
    root = read_file_list("MICROPYTHON_BOOTLOADER") + read_file_list("MICROPYTHON_NODE_CONFIG")

    assert list_files_under(flash) == sorted(
        [*root, "slots.json", *("a/" + module for module in slot), "a/board.py", "a/deployed_version.py"]
    )
    for module in slot:
        assert (flash / "a" / module).read_bytes() == (DEVICE_DIRECTORY / module).read_bytes()
    for module in read_file_list("MICROPYTHON_BOOTLOADER"):
        assert (flash / module).read_bytes() == (DEVICE_DIRECTORY / module).read_bytes()
    assert (flash / "a" / "board.py").read_bytes() == (DEVICE_DIRECTORY / "boards" / BOARD_FILE).read_bytes()
    assert json.loads((flash / "slots.json").read_text()) == {"active": "a", "pending": None, "outcome": None}


def test_no_stand_in_takes_the_place_of_a_device_module():
    stand_ins = {path.stem for path in STAND_IN_DIRECTORY.glob("*.py")}
    on_the_flash = {Path(name).stem for name in read_file_list("MICROPYTHON_AGENT_CODE")}
    on_the_flash |= {Path(name).stem for name in read_file_list("MICROPYTHON_BOOTLOADER")}
    on_the_flash |= {"board", "settings", "credentials", "deployed_version"}

    assert stand_ins & on_the_flash == set()


def test_the_settings_name_the_environment_and_pin_each_probe_by_a_rom(tmp_path):
    stage_virtual_flash(tmp_path)
    settings = read_settings(tmp_path / "node-config")
    wiring = json.loads((tmp_path / "wiring" / "wiring.json").read_text())

    assert settings["ENVIRONMENT"] == "sandbox"
    assert settings["BOARD"] == "pico_w"
    assert settings["RELAY_LINES"] == (20, 18)
    assert settings["FAILSAFE_LEVELS"] == {20: 1, 18: 1}
    [(linux_id, sensor_id)] = settings["PROBES"].items()
    assert (linux_id[:3], sensor_id) == ("28-", "air")
    assert wiring["probes"] == {linux_id: "crawlspace-air"}


def test_the_credentials_are_the_runs_own_and_readable_only_by_their_owner(tmp_path):
    stage_virtual_flash(tmp_path)
    credentials = tmp_path / "node-config" / "credentials.py"

    assert 'MQTT_PASSWORD = "sandbox-made-up"' in credentials.read_text()
    assert credentials.stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize(
    ("replaced", "replacement"),
    [('environment = "sandbox"', 'environment = "production"'), ('kind = "pico"', 'kind = "rpi"')],
)
def test_a_production_or_linux_node_is_never_written_as_a_virtual_board(tmp_path, replaced, replacement):
    agent_config = write_agent_config(tmp_path, AGENT_CONFIG.replace(replaced, replacement, 1))

    assert write_virtual_node(tmp_path, agent_config).returncode == 2
    assert not (tmp_path / "node-config").exists()


def is_image_built():
    if shutil.which("docker") is None:
        return False
    return subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode == 0


needs_the_unix_port = pytest.mark.skipif(
    not is_image_built(), reason="build it with: docker build -t %s apps/agent-micropython/virtual" % IMAGE
)


class World:
    """Answers as tools/sandbox's world does, and records every relay write."""

    def __init__(self):
        self.relay_writes = []
        world = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *arguments):
                return None

            def do_GET(self):  # noqa: N802
                if self.path.startswith("/sensor"):
                    self.answer({"temperature_c": WORLD_TEMPERATURE_CELSIUS})
                else:
                    self.answer({"sim_time": WORLD_TIME, "speed": 1.0})

            def do_POST(self):  # noqa: N802
                length = int(self.headers["Content-Length"])
                world.relay_writes.append(json.loads(self.rfile.read(length)))
                self.answer({})

            def answer(self, body):
                encoded = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture
def world():
    running_world = World()
    yield running_world
    running_world.server.shutdown()


def run_on_the_unix_port(tmp_path, world, script, flash=None):
    wiring = tmp_path / "wiring"
    wiring.mkdir(exist_ok=True)
    (wiring / "wiring.json").write_text(
        json.dumps(
            {"nodeId": NODE_ID, "worldUrl": world.url, "probes": {"28-3ce1d4436ee8": "crawlspace-air"}}
        )
    )
    (tmp_path / "check.py").write_text(script)
    flash_volume = ["-v", "%s:/flash" % flash] if flash is not None else []
    return subprocess.run(
        [
            *build_board_command_start(wiring),
            *flash_volume,
            "-v",
            "%s:/device:ro" % DEVICE_DIRECTORY,
            "-v",
            "%s:/check.py:ro" % (tmp_path / "check.py"),
            IMAGE,
            "/check.py",
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )


def build_board_command_start(wiring, container_name=None):
    name = ["--name", container_name] if container_name is not None else []
    return [
        "docker",
        "run",
        "--rm",
        *name,
        "--network",
        "host",
        "--user",
        "%d:%d" % (os.getuid(), os.getgid()),
        "-v",
        "%s:/stand_ins:ro" % STAND_IN_DIRECTORY,
        "-v",
        "%s:/wiring" % wiring,
    ]


STAND_IN_PATH = "import sys\nsys.path[:] = ['/stand_ins', '/device', '/device/boards']\n"


@needs_the_unix_port
def test_a_relay_line_writes_the_world_and_reads_back_through_the_real_board_file(tmp_path, world):
    script = STAND_IN_PATH + (
        "import machine, pico_w\n"
        "from relay_lines import ReleasedWhenHighLines\n"
        "lines = ReleasedWhenHighLines(machine, pico_w, (20, 18), {20: 1, 18: 1})\n"
        "lines.claim_at_failsafe()\n"
        "lines.write(20, 0)\n"
        "print(lines.read_level(20), lines.read_level(18))\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script)

    assert finished.stdout.split() == ["0", "1"], finished.stderr
    assert world.relay_writes == [
        {"node_id": NODE_ID, "pin": 20, "level": 1},
        {"node_id": NODE_ID, "pin": 18, "level": 1},
        {"node_id": NODE_ID, "pin": 20, "level": 0},
    ]


@needs_the_unix_port
def test_a_probe_reads_the_world_through_the_real_driver_by_its_rom(tmp_path, world):
    script = STAND_IN_PATH + (
        "import machine, onewire, ds18x20, time\n"
        "from ds18b20_probes import Ds18b20Probes\n"
        "bus = ds18x20.DS18X20(onewire.OneWire(machine.Pin(16)))\n"
        "probes = Ds18b20Probes(bus, {'28-3ce1d4436ee8': 'air'}, time.sleep_ms, print)\n"
        "probes.start()\n"
        "[reading] = probes.read_all()\n"
        "print(reading.sensor_id, reading.temperature_celsius)\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script)

    assert finished.stdout.split() == ["air", str(WORLD_TEMPERATURE_CELSIUS)], finished.stderr
    assert world.relay_writes == []


@needs_the_unix_port
def test_the_clock_reads_1970_at_power_on_and_the_world_once_ntp_sets_it(tmp_path, world):
    script = STAND_IN_PATH + (
        "import time, ntptime\n"
        "print(time.time())\n"
        "ntptime.settime()\n"
        "print(time.time(), type(time.time()).__name__, time.gmtime()[0])\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script)

    at_power_on, after_ntp, number_type, year = finished.stdout.split()
    assert int(at_power_on) < 5, finished.stderr
    assert abs(int(after_ntp) - WORLD_EPOCH_SECONDS) <= 2
    assert (number_type, year) == ("int", "2026")


@needs_the_unix_port
def test_a_missed_watchdog_feed_ends_the_process_as_a_reset(tmp_path, world):
    script = STAND_IN_PATH + (
        "import machine, time\nwatchdog = machine.WDT(timeout=500)\nwhile True:\n    time.sleep_ms(100)\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script)

    assert finished.returncode == RESET_EXIT_CODE, finished.stderr
    assert "not fed" in finished.stdout


@needs_the_unix_port
def test_a_fed_watchdog_lets_the_board_run_until_it_resets_itself(tmp_path, world):
    script = STAND_IN_PATH + (
        "import machine, time\n"
        "watchdog = machine.WDT(timeout=500)\n"
        "for tick in range(10):\n"
        "    watchdog.feed()\n"
        "    time.sleep_ms(100)\n"
        "print('still running')\n"
        "machine.reset()\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script)

    assert finished.returncode == RESET_EXIT_CODE, finished.stderr
    assert finished.stdout.split() == ["still", "running"]


def find_a_closed_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def read_lines_until(process, wanted_line_start, deadline_seconds):
    lines = []
    deadline = time.monotonic() + deadline_seconds
    for line in process.stdout:
        lines.append(line.rstrip())
        if line.startswith(wanted_line_start) or time.monotonic() > deadline:
            break
    return lines


@needs_the_unix_port
def test_slots_json_written_through_the_mounted_flash_changes_on_the_host(tmp_path, world):
    flash = stage_virtual_flash(tmp_path)
    script = (
        "import sys\n"
        "sys.path[:] = ['/stand_ins']\n"
        "import power_on\n"
        "power_on.mount_the_flash_as_root()\n"
        "sys.path[:] = ['/stand_ins'] + power_on.BOARD_MODULE_PATH\n"
        "import slots\n"
        "slots.SlotStore().start_pending('b', 'update-1', '9.9.9')\n"
        "print(slots.SlotStore().read()['pending']['slot'])\n"
    )
    finished = run_on_the_unix_port(tmp_path, world, script, flash=flash)

    assert finished.stdout.split() == ["b"], finished.stderr
    state = json.loads((flash / "slots.json").read_text())
    assert state["active"] == "a"
    assert state["pending"] == {"slot": "b", "commandId": "update-1", "version": "9.9.9", "attempts": 0}
    assert not (flash / "slots.json.new").exists()


@needs_the_unix_port
def test_power_on_boots_slot_a_and_runs_the_agent_as_far_as_the_broker(tmp_path, world):
    agent_config = AGENT_CONFIG.replace("http://127.0.0.1:7100", world.url).replace(
        "mqtt://127.0.0.1:1883", "mqtt://127.0.0.1:%d" % find_a_closed_port()
    )
    flash = stage_virtual_flash(tmp_path, agent_config)
    container_name = "tempestas-test-board-%s" % uuid.uuid4().hex[:8]
    command = [
        *build_board_command_start(tmp_path / "wiring", container_name),
        "-v",
        "%s:/flash" % flash,
        IMAGE,
        "/stand_ins/power_on.py",
    ]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        lines = read_lines_until(process, "broker connect failed", deadline_seconds=45)
    finally:
        subprocess.run(["docker", "rm", "-f", container_name], capture_output=True)
        process.wait(timeout=30)

    assert "booting slot a" in lines, lines
    assert lines[-1].startswith("broker connect failed"), lines
    assert {"node_id": NODE_ID, "pin": 20, "level": 1} in world.relay_writes
