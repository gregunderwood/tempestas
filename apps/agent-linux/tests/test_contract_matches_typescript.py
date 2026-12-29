"""The anti-drift test: parse mqtt-contract.ts and assert the Python mirror agrees with it."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from tempestas_agent import config, contract

TYPESCRIPT_CONTRACT = (
    Path(__file__).resolve().parents[3] / "libs/domain/src/lib/hardware/mqtt-contract.ts"
)


@pytest.fixture(scope="module")
def source() -> str:
    assert TYPESCRIPT_CONTRACT.exists(), f"the contract moved: {TYPESCRIPT_CONTRACT}"
    return TYPESCRIPT_CONTRACT.read_text()


def test_root_matches(source: str):
    version = re.search(r"MQTT_CONTRACT_VERSION = '([^']+)'", source)
    assert version and version.group(1) == contract.MQTT_CONTRACT_VERSION
    assert f"tempestas/{version.group(1)}" == contract.MQTT_ROOT


def test_contract_version_matches(source: str):
    major = re.search(r"MQTT_CONTRACT_MAJOR = (\d+);", source)
    minor = re.search(r"MQTT_CONTRACT_MINOR = (\d+);", source)
    assert major and int(major.group(1)) == contract.SUPPORTED_MAJOR
    assert minor, "MQTT_CONTRACT_MINOR not found in the TypeScript contract"
    typescript_minor = int(minor.group(1))
    assert typescript_minor >= contract.MQTT_CONTRACT_MINOR, "agent is ahead of the contract"


def test_every_schema_matches(source: str):
    block = re.search(r"MQTT_SCHEMAS = \{(.*?)\} as const;", source, re.S)
    assert block, "MQTT_SCHEMAS not found in the TypeScript contract"
    typescript_schemas = dict(re.findall(r"(\w+):\s*'([^']+)'", block.group(1)))

    assert typescript_schemas, "parsed no schemas - the anti-drift test would pass vacuously"
    assert typescript_schemas == contract.SCHEMAS


def test_every_topic_builder_matches(source: str):
    block = re.search(r"mqttTopics = \{(.*?)\} as const;", source, re.S)
    assert block, "mqttTopics not found"
    body = block.group(1)

    # Each TypeScript template literal is rendered with the arguments the Python builder gets.
    cases = {
        "hello": (contract.build_hello_topic("n"), {"nodeId": "n"}),
        "status": (contract.build_status_topic("n"), {"nodeId": "n"}),
        "gpioSet": (contract.build_gpio_set_topic("n"), {"nodeId": "n"}),
        "gpioResult": (contract.build_gpio_result_topic("n"), {"nodeId": "n"}),
        "heartbeat": (contract.build_heartbeat_topic("n"), {"nodeId": "n"}),
        "alarm": (contract.build_alarm_topic("n"), {"nodeId": "n"}),
        "update": (contract.build_update_topic("n"), {"nodeId": "n"}),
        "updateStatus": (contract.build_update_status_topic("n"), {"nodeId": "n"}),
        "nodeConfig": (contract.build_node_config_topic("n"), {"nodeId": "n"}),
        "nodeConfigResult": (contract.build_node_config_result_topic("n"), {"nodeId": "n"}),
        "reboot": (contract.build_reboot_topic("n"), {"nodeId": "n"}),
        "sample": (contract.build_sample_topic("n", "s"), {"nodeId": "n", "sensorId": "s"}),
        "gpioState": (contract.build_gpio_state_topic("n", 16), {"nodeId": "n", "pin": "16"}),
    }

    for name, (python_topic, placeholders) in cases.items():
        # `\s*` after the arrow: prettier wrapping a longer builder is formatting, not drift.
        match = re.search(rf"\b{name}: \([^)]*\) =>\s*`([^`]+)`", body)
        assert match, f"no topic builder for {name} in the TypeScript contract"
        rendered = match.group(1).replace("${MQTT_ROOT}", contract.MQTT_ROOT)
        for placeholder, value in placeholders.items():
            rendered = rendered.replace(f"${{{placeholder}}}", value)
        assert "${" not in rendered, f"unsubstituted placeholder in {name}: {rendered}"
        assert rendered == python_topic, f"{name} drifted"


def test_every_server_topic_matches(source: str):
    block = re.search(r"mqttTopics = \{(.*?)\} as const;", source, re.S)
    assert block, "mqttTopics not found"
    cases = {
        "serverStatus": contract.SERVER_STATUS_TOPIC,
        "helloRequest": contract.HELLO_REQUEST_TOPIC,
    }

    for name, python_topic in cases.items():
        match = re.search(rf"\b{name}: `([^`]+)`", block.group(1))
        assert match, f"no topic {name} in the TypeScript contract"
        assert match.group(1).replace("${MQTT_ROOT}", contract.MQTT_ROOT) == python_topic


def test_qos_and_retain_match(source: str):
    block = re.search(r"mqttQos = \{(.*?)\} as const;", source, re.S)
    assert block, "mqttQos not found"
    typescript_qos = {
        name: (int(qos), retain == "true")
        for name, qos, retain in re.findall(
            r"(\w+): \{ qos: (\d), retain: (true|false) \}", block.group(1)
        )
    }
    assert typescript_qos, "parsed no QoS entries"
    assert set(contract.QOS) == set(typescript_qos), "the two contracts name different topics"

    for name, expected in typescript_qos.items():
        assert name in contract.QOS, f"the Python contract is missing {name}"
        assert contract.QOS[name] == expected, f"{name} QoS/retain drifted"


def test_every_update_state_matches(source: str):
    block = re.search(r"export enum UpdateState \{(.*?)\}", source, re.S)
    assert block, "UpdateState not found in the TypeScript contract"
    typescript_states = set(re.findall(r"=\s*'([^']+)'", block.group(1)))

    assert typescript_states, "parsed no update states"
    python_states = {
        value for name, value in vars(contract.UpdateState).items() if not name.startswith("_")
    }
    assert python_states == typescript_states


def test_every_update_path_matches(source: str):
    block = re.search(r"export enum UpdatesThrough \{(.*?)\}", source, re.S)
    assert block, "UpdatesThrough not found in the TypeScript contract"
    typescript_paths = set(re.findall(r"=\s*'([^']+)'", block.group(1)))

    assert typescript_paths, "parsed no update paths"
    python_paths = {
        value for name, value in vars(contract.UpdatesThrough).items() if name.isupper()
    }
    assert python_paths == typescript_paths


def test_hello_names_the_update_path_in_the_same_field(source: str):
    block = re.search(r"interface HelloPayload extends MqttEnvelope \{(.*?)\n\}", source, re.S)
    assert block, "HelloPayload not found in the TypeScript contract"
    assert "updatesThrough" in re.findall(r"^\s*(\w+)\??:", block.group(1), re.M)


@pytest.mark.parametrize("payload_name", ["HelloPayload", "NodeConfigPayload"])
def test_the_deadman_is_in_the_same_field(source: str, payload_name: str):
    block = re.search(rf"interface {payload_name} extends MqttEnvelope \{{(.*?)\n\}}", source, re.S)
    assert block, f"{payload_name} not found in the TypeScript contract"
    assert contract.DEADMAN_FIELD in re.findall(r"^\s*(\w+)\??:", block.group(1), re.M)


def test_the_agent_is_on_the_minor_that_sends_a_deadman(source: str):
    minor = re.search(r"DEAD_MAN_CONTRACT = \{ major: 1, minor: (\d+) \}", source)
    assert minor, "DEAD_MAN_CONTRACT not found in the TypeScript contract"
    assert int(minor.group(1)) <= contract.MQTT_CONTRACT_MINOR


NODE_CONFIGURATION_MODEL = TYPESCRIPT_CONTRACT.parent.parent / "nodes/node-configuration.model.ts"


def test_the_deadman_bounds_and_default_match():
    model = NODE_CONFIGURATION_MODEL.read_text()
    default = re.search(r"DEFAULT_DEAD_MAN_S = (\d+);", model)
    longest = re.search(r"MAX_DEAD_MAN_S = (\d+);", model)
    assert default and int(default.group(1)) == config.DEFAULT_DEADMAN_S
    assert "MIN_DEAD_MAN_S = DEFAULT_DEAD_MAN_S;" in model
    assert config.DEFAULT_DEADMAN_S == config.MIN_LEADER_DEADMAN_S
    assert longest and int(longest.group(1)) == config.MAX_LEADER_DEADMAN_S


def test_commands_are_never_retained():
    for command in ("gpioSet", "update", "nodeConfig", "reboot"):
        _, retain = contract.QOS[command]
        assert retain is False, f"{command} must never be retained"


def test_heartbeat_names_the_accepted_version_in_the_same_field(source: str):
    block = re.search(r"interface HeartbeatPayload extends MqttEnvelope \{(.*?)\n\}", source, re.S)
    assert block, "HeartbeatPayload not found in the TypeScript contract"
    typescript_fields = re.findall(r"^\s*(\w+)\??:", block.group(1), re.M)

    assert contract.HEARTBEAT_ACCEPTED_VERSION_FIELD in typescript_fields


ENVIRONMENT_MODEL = TYPESCRIPT_CONTRACT.parent.parent / "environment/environment.model.ts"


def test_environment_names_follow_the_same_rule():
    source = ENVIRONMENT_MODEL.read_text()
    production = re.search(r"PRODUCTION_ENVIRONMENT: EnvironmentName = '([^']+)'", source)
    pattern = re.search(r"ENVIRONMENT_NAME_PATTERN = /(.+)/;", source)
    assert production and production.group(1) == contract.PRODUCTION_ENVIRONMENT
    assert pattern and pattern.group(1) == contract.ENVIRONMENT_NAME_PATTERN.pattern


def test_hello_names_the_environment_in_the_same_field(source: str):
    block = re.search(r"interface HelloPayload extends MqttEnvelope \{(.*?)\n\}", source, re.S)
    assert block, "HelloPayload not found in the TypeScript contract"
    assert "environment" in re.findall(r"^\s*(\w+)\??:", block.group(1), re.M)
