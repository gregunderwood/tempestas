"""The node's half of `config`: judge the leader's settings, refuse unsafe pins, and save them."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path

from . import contract
from .board import explain_pin_refusal
from .config import (
    AgentConfig,
    ConfigError,
    read_node_settings,
    refuse_real_hardware_in_a_virtual_environment,
)
from .update_command import (
    ANSWER_ALARM,
    ANSWER_LOG,
    judge_expiry,
    judge_ownership,
    parse_json_object,
)

ANSWER_RESULT = "result"
SETTABLE_SENSOR_KINDS = ("none", "scd4x", "ds18b20", "simulated")
GPIO_LEVELS = (0, 1)
SAVED_SETTINGS_MODE = 0o640
# Contract field -> agent.toml key, and the number type each must be.
SENSOR_NUMBER_FIELDS = {
    "sampleIntervalS": ("sample_interval_s", (int, float)),
    "temperatureOffsetC": ("temperature_offset_c", (int, float)),
    "altitudeM": ("altitude_m", (int,)),
}
SENSOR_FIELDS = {"kind", "sensorId", "probes", *SENSOR_NUMBER_FIELDS}
LINE_FIELDS = {"pin", "failsafe"}
PROBE_FIELDS = {"rom", "sensorId"}


class SettingsRefused(ValueError):
    """The settings are well-formed JSON but not something this node will run."""


@dataclass
class NodeConfigVerdict:
    is_accepted: bool
    answer: str | None = None
    reason: str | None = None
    alarm: str | None = None
    command_id: str | None = None
    revision: int | None = None
    refused_pins: list[dict] = field(default_factory=list)
    document: dict = field(default_factory=dict)


def judge_node_config(
    payload: bytes,
    *,
    is_retained: bool,
    bound_controller: str | None,
    is_configured_by_hand: bool,
    current_config: AgentConfig,
    is_simulated: bool,
    reserved_pins: dict[int, str],
    now: datetime,
) -> NodeConfigVerdict:
    delivery = judge_delivery(payload, is_retained, bound_controller, now)
    if not delivery.is_accepted:
        return delivery
    refusal = replace(delivery, is_accepted=False, answer=ANSWER_RESULT)
    if is_configured_by_hand:
        return replace(refusal, reason="this node is configured by agent.toml, which wins")
    try:
        document = build_settings_document(delivery.document, delivery.revision)
    except SettingsRefused as error:
        return replace(refusal, reason=str(error))
    refused_pins = find_refused_pins(delivery.document["lines"], reserved_pins)
    if refused_pins:
        return replace(
            refusal, reason="it names pins this node will not claim", refused_pins=refused_pins
        )
    try:
        check_settings_would_start(document, current_config, is_simulated)
    except ConfigError as error:
        return replace(refusal, reason=str(error))
    return replace(delivery, document=document)


def judge_delivery(
    payload: bytes, is_retained: bool, bound_controller: str | None, now: datetime
) -> NodeConfigVerdict:
    """The checks every command gets; an accepted verdict carries the parsed body."""
    if payload.strip() == b"":
        return NodeConfigVerdict(False, ANSWER_LOG, "empty payload (a retained clear)")
    if is_retained:
        return NodeConfigVerdict(
            False,
            ANSWER_ALARM,
            "config carried the retain flag",
            contract.AlarmCode.RETAINED_COMMAND_DROPPED,
        )
    body = parse_json_object(payload)
    if body is None:
        return NodeConfigVerdict(False, ANSWER_LOG, "payload is not a JSON object")
    if contract.read_schema_major(body.get("schema")) != contract.SUPPORTED_MAJOR:
        return NodeConfigVerdict(False, ANSWER_LOG, f"unsupported schema {body.get('schema')}")
    gate_refusal = judge_ownership(body.get("issuedBy"), bound_controller) or judge_expiry(
        body.get("expiresAt"), now
    )
    if gate_refusal is not None:
        return NodeConfigVerdict(
            False, gate_refusal.answer, gate_refusal.reason, gate_refusal.alarm
        )
    command_id = body.get("id")
    revision = body.get("revision")
    if not isinstance(command_id, str) or command_id == "":
        return NodeConfigVerdict(False, ANSWER_LOG, "config has no id")
    if not is_positive_whole_number(revision):
        return NodeConfigVerdict(
            False, ANSWER_LOG, f"config revision {revision!r} is not a positive whole number"
        )
    return NodeConfigVerdict(True, command_id=command_id, revision=revision, document=body)


def is_positive_whole_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def is_number_of_type(value, number_types: tuple[type, ...]) -> bool:
    return isinstance(value, number_types) and not isinstance(value, bool)


def build_settings_document(body: dict, revision: int) -> dict:
    """The contract's camelCase settings as the agent.toml-shaped document the agent loads."""
    return {
        "config_revision": revision,
        "sensor": build_sensor_section(body.get("sensor")),
        "gpio": build_gpio_section(body.get("lines")),
    }


def build_sensor_section(sensor) -> dict:
    if not isinstance(sensor, dict):
        raise SettingsRefused("config has no sensor object")
    refuse_unknown_fields("sensor", sensor, SENSOR_FIELDS)
    kind = sensor.get("kind")
    if kind not in SETTABLE_SENSOR_KINDS:
        kinds = ", ".join(SETTABLE_SENSOR_KINDS)
        raise SettingsRefused(f"sensor kind {json.dumps(kind)} is not one of {kinds}")
    section: dict = {"kind": kind}
    if "sensorId" in sensor:
        section["sensor_id"] = sensor["sensorId"]
    for contract_field, (key, number_types) in SENSOR_NUMBER_FIELDS.items():
        if contract_field not in sensor:
            continue
        if not is_number_of_type(sensor[contract_field], number_types):
            raise SettingsRefused(
                f"sensor {contract_field} {json.dumps(sensor[contract_field])} is not a number"
            )
        section[key] = sensor[contract_field]
    if "probes" in sensor:
        section["probes"] = build_probes(sensor["probes"])
    return section


def build_probes(probes) -> list[dict]:
    if not isinstance(probes, list):
        raise SettingsRefused("sensor probes is not a list")
    for probe in probes:
        if not isinstance(probe, dict):
            raise SettingsRefused("each sensor probe must be an object")
        refuse_unknown_fields("probe", probe, PROBE_FIELDS)
    return [
        {"rom": probe.get("rom", ""), "sensor_id": probe.get("sensorId", "")} for probe in probes
    ]


def build_gpio_section(lines) -> dict:
    if not isinstance(lines, list):
        raise SettingsRefused("config has no lines list")
    for line in lines:
        if not isinstance(line, dict):
            raise SettingsRefused("each line must be an object")
        refuse_unknown_fields("line", line, LINE_FIELDS)
        if not is_number_of_type(line.get("pin"), (int,)):
            raise SettingsRefused(f"line pin {json.dumps(line.get('pin'))} is not a whole number")
        if line.get("failsafe") not in GPIO_LEVELS or isinstance(line.get("failsafe"), bool):
            # No default: a heater or a fan failing on or off is the person's choice.
            raise SettingsRefused(f"BCM {line['pin']} needs a failsafe level of 0 or 1")
    return {
        "lines": [line["pin"] for line in lines],
        "failsafe": {str(line["pin"]): line["failsafe"] for line in lines},
    }


def refuse_unknown_fields(name: str, value: dict, known_fields: set[str]) -> None:
    unknown = sorted(set(value) - known_fields)
    if unknown:
        raise SettingsRefused(f"{name} has unknown fields: {', '.join(unknown)}")


def find_refused_pins(lines: list[dict], reserved_pins: dict[int, str]) -> list[dict]:
    refused: list[dict] = []
    seen: set[int] = set()
    for line in lines:
        pin = line["pin"]
        reason = explain_pin_refusal(pin, reserved_pins)
        if reason is None and pin in seen:
            reason = f"BCM {pin} is named by more than one line"
        seen.add(pin)
        if reason is not None:
            refused.append({"pin": pin, "reason": reason})
    return refused


def check_settings_would_start(
    document: dict, current_config: AgentConfig, is_simulated: bool
) -> None:
    """Refused now, rather than saved and then refused at every start."""
    sensor, gpio = read_node_settings(document)
    candidate = replace(current_config, sensor=sensor, gpio=gpio)
    refuse_real_hardware_in_a_virtual_environment(candidate, is_simulated)


def save_settings(path: str | Path, document: dict) -> None:
    """Replaces the saved settings whole: a power cut leaves the old file or the new."""
    target = Path(path)
    descriptor, temporary_name = tempfile.mkstemp(dir=target.parent, prefix=".node-config-")
    try:
        with os.fdopen(descriptor, "w") as temporary_file:
            json.dump(document, temporary_file, indent=2, sort_keys=True)
            temporary_file.flush()
            os.fsync(temporary_file.fileno())
        os.chmod(temporary_name, SAVED_SETTINGS_MODE)
        os.replace(temporary_name, target)
    except BaseException:
        Path(temporary_name).unlink(missing_ok=True)
        raise
    sync_directory(target.parent)


def sync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
