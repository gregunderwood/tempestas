"""`join`: the code becomes agent.env and nothing else, and no failure says the password."""

from __future__ import annotations

import io
import json
import stat
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace

import pytest

from tempestas_agent import join
from tempestas_agent.config import MqttConfig

CODE = "7K3M-9QWX-2PRT"
PASSWORD = "S3cretBrokerPassword"
LOGIN = {
    "nodeId": "greenhouse",
    "kind": "agent",
    "mqttUrl": "mqtt://leader.local:1883",
    "nodeLogin": {"username": "greenhouse", "password": PASSWORD},
}
BROKER = MqttConfig("mqtt://leader.local:1883", "greenhouse", PASSWORD)


@pytest.fixture
def settings_file(tmp_path, monkeypatch):
    settings_file = tmp_path / "agent.env"
    monkeypatch.setattr(join, "AGENT_SETTINGS_FILE", settings_file)
    return settings_file


@pytest.fixture
def box(settings_file, monkeypatch):
    """The parts of the box outside this process: its systemd, its broker connection, its stdin."""
    box = SimpleNamespace(
        settings_file=settings_file, commands=[], systemctl_status=0, is_login_taken=True
    )

    def run_command(command, **_options):
        box.commands.append(command)
        return SimpleNamespace(returncode=box.systemctl_status)

    monkeypatch.setattr(join.subprocess, "run", run_command)
    monkeypatch.setattr(join, "clear_what_the_old_box_left", lambda *_: box.is_login_taken)
    monkeypatch.setattr("sys.stdin", io.StringIO(f"{CODE}\n"))
    return box


@contextmanager
def leader_answering(status: int, body: bytes, announced_length: int | None = None):
    received = []

    class Leader(BaseHTTPRequestHandler):
        def do_POST(self):
            request_body = self.rfile.read(int(self.headers["Content-Length"]))
            received.append((self.path, json.loads(request_body)))
            self.send_response(status)
            self.send_header("Content-Length", str(announced_length or len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_arguments):
            pass

    leader = HTTPServer(("127.0.0.1", 0), Leader)
    threading.Thread(target=leader.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{leader.server_port}", received
    finally:
        leader.shutdown()
        leader.server_close()


def refuse_with(message: str) -> bytes:
    return json.dumps({"code": "SOME_CODE", "message": message}).encode()


def test_writes_only_the_login_for_root_alone_and_starts_the_agent(box, capsys):
    with leader_answering(200, json.dumps(LOGIN).encode()) as (leader_url, received):
        assert join.main([leader_url]) == join.EXIT_JOINED

    assert received == [("/api/boxes/join", {"code": CODE})]
    assert [path.name for path in box.settings_file.parent.iterdir()] == ["agent.env"]
    assert stat.S_IMODE(box.settings_file.stat().st_mode) == 0o600
    assert box.settings_file.read_text() == (
        "TEMPESTAS_NODE_ID=greenhouse\n"
        "MQTT_URL=mqtt://leader.local:1883\n"
        "MQTT_USERNAME=greenhouse\n"
        f"MQTT_PASSWORD={PASSWORD}\n"
    )
    assert box.commands[-1] == ["systemctl", "restart", "tempestas-agent"]
    assert_says_no_secret(capsys)


@pytest.mark.parametrize(
    ("status", "message", "next_step"),
    [
        (403, "That join code does not work.", "paste the new command"),
        (409, "An agent is already named greenhouse.", "paste the new command"),
        (429, "Too many requests.", "Wait a minute. Paste the same command again."),
        (503, "The helper is missing.", "The code still works. Paste the same command again."),
        (500, "Internal server error", "Paste the same command again."),
    ],
)
def test_a_refusal_says_why_and_what_to_do_and_leaves_no_login(
    box, capsys, status, message, next_step
):
    with leader_answering(status, refuse_with(message)) as (leader_url, _received):
        assert join.main([leader_url]) == join.EXIT_NOT_JOINED

    said = capsys.readouterr().err
    assert message in said
    assert next_step in said
    assert "no login, so the agent does not run" in said
    assert list(box.settings_file.parent.iterdir()) == []
    assert box.commands == []


def test_a_refusal_keeps_the_login_an_earlier_join_wrote(box, capsys):
    box.settings_file.write_text("MQTT_PASSWORD=earlier\n")
    with leader_answering(403, refuse_with("No.")) as (leader_url, _received):
        join.main([leader_url])

    assert box.settings_file.read_text() == "MQTT_PASSWORD=earlier\n"
    assert "keeps the login it had before" in capsys.readouterr().err


def test_a_refusal_with_no_message_still_says_what_happened(box, capsys):
    with leader_answering(502, b"<html>bad gateway</html>") as (leader_url, _received):
        join.main([leader_url])

    assert "The leader answered 502." in capsys.readouterr().err


def test_a_leader_out_of_reach_has_not_used_the_code(box, capsys):
    assert join.main(["http://127.0.0.1:9"]) == join.EXIT_NOT_JOINED

    said = capsys.readouterr().err
    assert "does not answer" in said
    assert "The code was not used." in said
    assert not box.settings_file.exists()


def test_an_answer_cut_short_never_shows_what_arrived(box, capsys):
    body = json.dumps(LOGIN).encode()
    with leader_answering(200, body[:-10], announced_length=len(body)) as (leader_url, _received):
        assert join.main([leader_url]) == join.EXIT_NOT_JOINED

    assert_says_no_secret(capsys)
    assert not box.settings_file.exists()


@pytest.mark.parametrize(
    "changed",
    [
        {"kind": "pico"},
        {"nodeId": "greenhouse\nLD_PRELOAD=/tmp/evil.so"},
        {"mqttUrl": "mqtt://leader.local:1883 "},
        {"nodeLogin": {"username": "greenhouse", "password": f"{PASSWORD}'"}},
        {"nodeLogin": None},
    ],
)
def test_an_answer_it_cannot_write_plainly_is_refused_without_repeating_it(box, capsys, changed):
    with leader_answering(200, json.dumps({**LOGIN, **changed}).encode()) as (leader_url, _):
        assert join.main([leader_url]) == join.EXIT_NOT_JOINED

    assert_says_no_secret(capsys)
    assert not box.settings_file.exists()


def test_a_folder_it_cannot_write_costs_no_code(box, monkeypatch, capsys):
    monkeypatch.setattr(join, "AGENT_SETTINGS_FILE", box.settings_file.parent / "gone" / "file")
    with leader_answering(200, json.dumps(LOGIN).encode()) as (leader_url, received):
        assert join.main([leader_url]) == join.EXIT_NOT_JOINED

    assert received == []
    assert "The code was not used." in capsys.readouterr().err


def test_a_broker_out_of_reach_still_starts_the_agent_and_says_how_long_it_has(box, capsys):
    box.is_login_taken = False
    with leader_answering(200, json.dumps(LOGIN).encode()) as (leader_url, _received):
        assert join.main([leader_url]) == join.EXIT_JOINED

    assert "within 15 minutes" in capsys.readouterr().err
    assert box.commands[-1] == ["systemctl", "restart", "tempestas-agent"]


def test_an_agent_that_does_not_start_keeps_its_login_and_says_how_to_start_it(box, capsys):
    box.systemctl_status = 1
    with leader_answering(200, json.dumps(LOGIN).encode()) as (leader_url, _received):
        assert join.main([leader_url]) == join.EXIT_NOT_JOINED

    assert "systemctl restart tempestas-agent" in capsys.readouterr().err
    assert box.settings_file.exists()


def assert_says_no_secret(capsys) -> None:
    said = capsys.readouterr()
    assert PASSWORD not in said.out + said.err
    assert CODE not in said.out + said.err


class StandInBrokerClient:
    def __init__(self, is_refusing: bool = False, is_out_of_reach: bool = False):
        self.is_refusing = is_refusing
        self.is_out_of_reach = is_out_of_reach
        self.published = []
        self.is_connected = False
        self.login = None

    def username_pw_set(self, username, password):
        self.login = (username, password)

    def connect(self, _host, _port, keepalive):
        if self.is_out_of_reach:
            raise ConnectionRefusedError
        self.is_connected = True

    def loop_start(self):
        self.on_connect(self, None, None, SimpleNamespace(is_failure=self.is_refusing))

    def publish(self, topic, payload, qos, retain):
        self.published.append((topic, payload, qos, retain))
        return SimpleNamespace(wait_for_publish=lambda _timeout: None, is_published=lambda: True)

    def disconnect(self):
        self.is_connected = False

    def loop_stop(self):
        pass


def test_says_offline_and_forgets_every_relay_level_the_old_box_reported():
    client = StandInBrokerClient()

    assert join.clear_what_the_old_box_left("greenhouse", BROKER, lambda _node_id: client)

    assert client.login == ("greenhouse", PASSWORD)
    status_topic, status, _qos, is_status_retained = client.published[0]
    assert status_topic.endswith("/greenhouse/status")
    assert json.loads(status)["state"] == "offline"
    assert is_status_retained
    cleared = client.published[1:]
    assert len(cleared) == 26
    assert all("/gpio/state/" in topic for topic, *_ in cleared)
    assert all(payload == b"" and retain for _topic, payload, _qos, retain in cleared)
    assert not client.is_connected


@pytest.mark.parametrize("trouble", ["is_refusing", "is_out_of_reach"])
def test_publishes_nothing_when_the_broker_does_not_take_the_login(monkeypatch, trouble):
    monkeypatch.setattr(join, "BROKER_ANSWER_TIMEOUT_S", 0.01)
    client = StandInBrokerClient(**{trouble: True})

    assert not join.clear_what_the_old_box_left("greenhouse", BROKER, lambda _node_id: client)
    assert client.published == []


def test_the_login_never_shows_its_password():
    assert PASSWORD not in repr(
        join.BoxLogin("greenhouse", "mqtt://leader", "greenhouse", PASSWORD)
    )


@pytest.mark.parametrize("arguments", [[], ["http://leader.local:7000", CODE]])
def test_a_code_on_the_command_line_is_refused(arguments):
    assert join.main(arguments) == join.EXIT_USAGE
