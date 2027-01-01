"""`join <leader url>`: exchange the one-time code on stdin for this machine's broker login."""

from __future__ import annotations

import http.client
import json
import os
import re
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import paho.mqtt.client as mqtt

from . import contract
from .board import HEADER_PINS
from .config import MqttConfig
from .instants import format_instant
from .release_layout import sync_directory
from .runtime import AGENT_SERVICE

COMMAND_NAME = "join"
EXIT_JOINED = 0
EXIT_NOT_JOINED = 1
EXIT_USAGE = 2
AGENT_SETTINGS_FILE = Path("/etc/tempestas/agent.env")
JOIN_PATH = "/api/machines/join"
# A leader released before the machines address knows only this one.
JOIN_PATH_OF_EARLIER_LEADERS = "/api/boxes/join"
UNKNOWN_ADDRESS_MESSAGE = f"Cannot POST {JOIN_PATH}"
MACHINE_KIND = "agent"
# The leader waits for its broker-login helper before it answers.
LEADER_ANSWER_TIMEOUT_S = 60
BROKER_ANSWER_TIMEOUT_S = 10
LONGEST_ANSWER_BYTES = 64 * 1024
PRIVATE_FILE_MODE = 0o600
# Plain in a systemd environment file: nothing it would unquote, unescape or read as a second line.
PLAIN_SETTING_VALUE = re.compile(r"[A-Za-z0-9._~:/\[\]@+=-]+", re.ASCII)
UNPRINTABLE_CHARACTERS = re.compile(r"[^\x20-\x7e\u2018\u2019]")
PASTE_AGAIN = "Paste the same command again."
PASTE_THE_NEW_COMMAND = "Then paste the new command here."
MAKE_A_NEW_CODE = f"Make a new code with Add hardware on the leader. {PASTE_THE_NEW_COMMAND}"
CANCEL_FIRST = f"Cancel this machine on the leader's Hardware page first. {MAKE_A_NEW_CODE}"


class JoinFailure(Exception):
    """What happened, the state this machine is in, and what to do next, in words for the owner."""


@dataclass(frozen=True)
class MachineLogin:
    node_id: str
    mqtt_url: str
    username: str
    password: str = field(repr=False)


def main(arguments: list[str]) -> int:
    if len(arguments) != 1:
        print(f"usage: {COMMAND_NAME} <leader url>, with the join code on stdin", file=sys.stderr)
        return EXIT_USAGE
    try:
        join(leader_url=arguments[0], code=sys.stdin.readline().strip())
    except JoinFailure as failure:
        print(f"NOT JOINED: {failure}", file=sys.stderr)
        return EXIT_NOT_JOINED
    return EXIT_JOINED


def join(leader_url: str, code: str) -> None:
    settings_file = PrivateSettingsFile.open_beside(AGENT_SETTINGS_FILE)
    try:
        login = exchange_code(leader_url, code)
        settings_file.replace_with(compose_agent_settings(login))
    finally:
        settings_file.discard()
    print(f"The leader gave this machine its login: it is now {login.node_id}.")
    say_how_the_broker_answered(login)
    restart_agent()
    print(
        f"Joined. Look for {login.node_id} on the leader's Hardware page. It drives no relay "
        "until the leader sends its configuration."
    )


class PrivateSettingsFile:
    """Made before the code is spent, so a disk that cannot be written costs no code."""

    def __init__(self, target: Path, partial: Path, descriptor: int):
        self.target = target
        self.partial = partial
        self.descriptor = descriptor

    @classmethod
    def open_beside(cls, target: Path) -> PrivateSettingsFile:
        partial = target.with_name(f".{target.name}.joining")
        try:
            partial.unlink(missing_ok=True)
            descriptor = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, PRIVATE_FILE_MODE)
        except OSError as error:
            raise JoinFailure(
                f"this machine cannot write {target}: {error.strerror}. The code was not used. "
                f"{describe_machine_state()} {PASTE_AGAIN}"
            ) from None
        return cls(target, partial, descriptor)

    def replace_with(self, settings: str) -> None:
        try:
            with os.fdopen(self.descriptor, "w", closefd=False) as stream:
                stream.write(settings)
                stream.flush()
                os.fsync(self.descriptor)
            os.replace(self.partial, self.target)
            sync_directory(self.target.parent)
        except OSError as error:
            raise JoinFailure(
                f"this machine could not save its login in {self.target}: {error.strerror}. "
                f"The code is used. {CANCEL_FIRST}"
            ) from None

    def discard(self) -> None:
        os.close(self.descriptor)
        self.partial.unlink(missing_ok=True)


class LeaderRefusal(Exception):
    def __init__(self, status: int, message: str | None):
        super().__init__(status)
        self.status = status
        self.message = message

    def is_unknown_address(self) -> bool:
        return self.status == http.HTTPStatus.NOT_FOUND and self.message == UNKNOWN_ADDRESS_MESSAGE


def exchange_code(leader_url: str, code: str) -> MachineLogin:
    try:
        return read_login(post_code_to_a_known_address(leader_url, code))
    except LeaderRefusal as refusal:
        raise JoinFailure(describe_refusal(refusal)) from None


# Any other refusal may have read the code, so only an unknown address is worth the older one.
def post_code_to_a_known_address(leader_url: str, code: str) -> bytes:
    try:
        return post_code(leader_url, JOIN_PATH, code)
    except LeaderRefusal as refusal:
        if not refusal.is_unknown_address():
            raise
    return post_code(leader_url, JOIN_PATH_OF_EARLIER_LEADERS, code)


def post_code(leader_url: str, join_path: str, code: str) -> bytes:
    request = urllib.request.Request(
        f"{leader_url.rstrip('/')}{join_path}",
        data=json.dumps({"code": code}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=LEADER_ANSWER_TIMEOUT_S) as response:
            return response.read(LONGEST_ANSWER_BYTES)
    except urllib.error.HTTPError as refusal:
        raise LeaderRefusal(refusal.code, read_refusal_message(refusal)) from None
    except urllib.error.URLError as error:
        raise JoinFailure(describe_no_answer(leader_url, error.reason)) from None
    except (OSError, http.client.HTTPException) as error:
        raise JoinFailure(describe_lost_answer(leader_url, error)) from None


def describe_refusal(refusal: LeaderRefusal) -> str:
    reason = refusal.message or f"The leader answered {refusal.status}."
    return f"{describe_machine_state()} {reason} {choose_next_step(refusal.status)}"


def describe_machine_state() -> str:
    if AGENT_SETTINGS_FILE.exists():
        return "This machine keeps the login it had before."
    return "This machine has the agent installed, but no login, so the agent does not run."


def choose_next_step(status: int) -> str:
    next_steps = {
        http.HTTPStatus.FORBIDDEN: PASTE_THE_NEW_COMMAND,
        http.HTTPStatus.CONFLICT: PASTE_THE_NEW_COMMAND,
        http.HTTPStatus.TOO_MANY_REQUESTS: f"Wait a minute. {PASTE_AGAIN}",
        http.HTTPStatus.SERVICE_UNAVAILABLE: f"The code still works. {PASTE_AGAIN}",
    }
    return next_steps.get(status, f"{PASTE_AGAIN} If the code is refused then, make a new one.")


def read_refusal_message(refusal: urllib.error.HTTPError) -> str | None:
    try:
        message = json.loads(refusal.read(LONGEST_ANSWER_BYTES))["message"]
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        return None
    return UNPRINTABLE_CHARACTERS.sub("", message) if isinstance(message, str) else None


def describe_no_answer(leader_url: str, reason: object) -> str:
    return (
        f"the leader does not answer at {leader_url} ({reason}). The code was not used. "
        f"{describe_machine_state()} Check that the leader is on. {PASTE_AGAIN}"
    )


def describe_lost_answer(leader_url: str, error: Exception) -> str:
    return (
        f"the leader at {leader_url} was sent the code, but its answer did not arrive "
        f"({type(error).__name__}). {describe_machine_state()} {PASTE_AGAIN} "
        "If the code is refused then, cancel this machine on the leader's Hardware page and make a "
        "new one."
    )


# Never says what the answer held: it carries the password.
def read_login(answer: bytes) -> MachineLogin:
    try:
        joined_machine = json.loads(answer)
        login = MachineLogin(
            node_id=joined_machine["nodeId"],
            mqtt_url=joined_machine["mqttUrl"],
            username=joined_machine["nodeLogin"]["username"],
            password=joined_machine["nodeLogin"]["password"],
        )
        is_usable = joined_machine["kind"] == MACHINE_KIND and is_plain(login)
    except (ValueError, KeyError, TypeError):
        is_usable = False
    if not is_usable:
        raise JoinFailure(
            "the leader's answer is not one this version of the agent understands. "
            f"The code is used. {describe_machine_state()} Update the leader. {CANCEL_FIRST}"
        )
    return login


def is_plain(login: MachineLogin) -> bool:
    values = (login.node_id, login.mqtt_url, login.username, login.password)
    return all(PLAIN_SETTING_VALUE.fullmatch(value) for value in values)


def compose_agent_settings(login: MachineLogin) -> str:
    return (
        f"TEMPESTAS_NODE_ID={login.node_id}\n"
        f"MQTT_URL={login.mqtt_url}\n"
        f"MQTT_USERNAME={login.username}\n"
        f"MQTT_PASSWORD={login.password}\n"
    )


def say_how_the_broker_answered(login: MachineLogin) -> None:
    broker = MqttConfig(login.mqtt_url, login.username, login.password)
    if clear_what_the_old_machine_left(login.node_id, broker):
        print("The broker took the login.")
        return
    print(
        f"The broker at {broker.host}:{broker.port} did not take the login within "
        f"{BROKER_ANSWER_TIMEOUT_S} s. The agent keeps trying; if it does not connect within "
        "15 minutes the leader removes the login, and this machine needs a new code.",
        file=sys.stderr,
    )


def clear_what_the_old_machine_left(
    node_id: str,
    broker: MqttConfig,
    make_client: Callable[[str], mqtt.Client] | None = None,
) -> bool:
    """Cutting a machine off sends no will, so its last word would still say online, relays on."""
    client = (make_client or make_mqtt_client)(node_id)
    client.username_pw_set(broker.username, broker.password)
    is_accepted = threading.Event()

    def on_connect(_client, _userdata, _flags, reason_code, _properties=None):
        if not reason_code.is_failure:
            is_accepted.set()

    client.on_connect = on_connect
    try:
        client.connect(broker.host, broker.port, keepalive=broker.keepalive_s)
    except OSError:
        return False
    client.loop_start()
    try:
        return is_accepted.wait(BROKER_ANSWER_TIMEOUT_S) and publish_fresh_start(client, node_id)
    finally:
        client.disconnect()
        client.loop_stop()


def make_mqtt_client(node_id: str) -> mqtt.Client:
    client = mqtt.Client(
        mqtt.CallbackAPIVersion.VERSION2, client_id=f"tempestas-{node_id}", clean_session=True
    )
    client.connect_timeout = BROKER_ANSWER_TIMEOUT_S
    return client


def publish_fresh_start(client: mqtt.Client, node_id: str) -> bool:
    messages = [publish_offline(client, node_id), *clear_reported_levels(client, node_id)]
    with suppress(RuntimeError, ValueError):
        for message in messages:
            message.wait_for_publish(BROKER_ANSWER_TIMEOUT_S)
    return all(message.is_published() for message in messages)


def publish_offline(client: mqtt.Client, node_id: str) -> mqtt.MQTTMessageInfo:
    qos, retain = contract.QOS["status"]
    payload = {
        "schema": contract.SCHEMAS["status"],
        "node": node_id,
        "ts": format_instant(datetime.now(UTC)),
        "state": "offline",
    }
    return client.publish(
        contract.build_status_topic(node_id), json.dumps(payload), qos=qos, retain=retain
    )


def clear_reported_levels(client: mqtt.Client, node_id: str) -> list[mqtt.MQTTMessageInfo]:
    qos, retain = contract.QOS["gpioState"]
    return [
        client.publish(contract.build_gpio_state_topic(node_id, pin), b"", qos=qos, retain=retain)
        for pin in HEADER_PINS
    ]


def restart_agent() -> None:
    subprocess.run(["systemctl", "reset-failed", AGENT_SERVICE], capture_output=True)
    completed = subprocess.run(["systemctl", "restart", AGENT_SERVICE], capture_output=True)
    if completed.returncode != 0:
        raise JoinFailure(
            f"this machine has its login, but {AGENT_SERVICE} did not start. "
            f"See journalctl -u {AGENT_SERVICE}, then run systemctl restart {AGENT_SERVICE}. "
            "If it does not connect within 15 minutes the leader removes the login, and this "
            "machine needs a new code."
        )
