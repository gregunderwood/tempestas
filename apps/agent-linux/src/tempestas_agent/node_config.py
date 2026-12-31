"""The node's half of `config`: judge the leader's settings, refuse unsafe pins, and save them."""

from __future__ import annotations

import json
import logging
import os
import tempfile
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime
from pathlib import Path

from . import contract
from .board import HEADER_PINS, I2C_PINS, BusSettings, explain_pin_refusal
from .board_requests import BOARD_SETTINGS_KEY, is_request_id
from .config import (
    REMOVED_LINES_KEY,
    SAVED_DEADMAN_KEY,
    AgentConfig,
    ConfigError,
    GpioConfig,
    SensorConfig,
    read_leader_deadman,
    read_node_settings,
    refuse_real_hardware_in_a_virtual_environment,
)
from .update_command import ANSWER_LOG, judge_expiry, screen_owned_command

log = logging.getLogger("tempestas.agent")

ANSWER_RESULT = "result"
SETTABLE_SENSOR_KINDS = ("none", "scd4x", "ds18b20", "simulated")
SIMULATED_SENSOR_KIND = "simulated"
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
BOARD_SETTINGS_FIELDS = {"isI2cOn", "oneWirePin"}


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
    # The command as it arrived, then the agent.toml-shaped settings built from it.
    body: dict = field(default_factory=dict)
    document: dict = field(default_factory=dict)
    sensor: SensorConfig | None = None
    gpio: GpioConfig | None = None
    bus_settings: BusSettings | None = None
    deadman_s: float | None = None


def judge_node_config(
    payload: bytes,
    *,
    is_retained: bool,
    bound_controller: str | None,
    takes_settings_from_leader: bool,
    current_config: AgentConfig,
    is_simulated: bool,
    read_reserved_pins: Callable[[str, BusSettings | None], dict[int, str]],
    header_chip_label: str | None,
    now: datetime,
    header_pins: tuple[int, ...] = tuple(HEADER_PINS),
    can_write_board_settings: bool = False,
) -> NodeConfigVerdict:
    delivery = judge_delivery(payload, is_retained, bound_controller, now)
    if not delivery.is_accepted:
        return delivery
    if not takes_settings_from_leader:
        return build_refusal(
            delivery,
            "this agent takes no settings from the leader: agent.toml configures it, "
            "or it runs without --saved-config",
        )
    try:
        bus_settings = read_bus_settings(delivery, header_pins, can_write_board_settings)
        document = build_settings_document(delivery, header_chip_label, bus_settings)
    except SettingsRefused as error:
        return build_refusal(delivery, str(error))
    reserved_pins = read_reserved_pins(document["sensor"]["kind"], bus_settings)
    refused_pins = find_refused_pins(delivery.body["lines"], reserved_pins, header_pins)
    if refused_pins:
        refusal = build_refusal(delivery, "it names pins this agent will not claim")
        return replace(refusal, refused_pins=refused_pins)
    try:
        sensor, gpio = check_settings_would_start(document, current_config, is_simulated)
        deadman_s = read_leader_deadman(document)
    except ConfigError as error:
        return build_refusal(delivery, str(error))
    return replace(
        delivery,
        document=document,
        sensor=sensor,
        gpio=gpio,
        bus_settings=bus_settings,
        deadman_s=deadman_s,
    )


def judge_delivery(
    payload: bytes, is_retained: bool, bound_controller: str | None, now: datetime
) -> NodeConfigVerdict:
    """The checks every owned command gets; an accepted verdict carries the parsed body."""
    screen_refusal, body = screen_owned_command(payload, is_retained, bound_controller, "config")
    gate_refusal = screen_refusal or judge_expiry(body.get("expiresAt"), now, "config")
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
    return NodeConfigVerdict(True, command_id=command_id, revision=revision, body=body)


def build_refusal(verdict: NodeConfigVerdict, reason: str) -> NodeConfigVerdict:
    return replace(verdict, is_accepted=False, answer=ANSWER_RESULT, reason=reason)


def is_positive_whole_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def is_number_of_type(value, number_types: tuple[type, ...]) -> bool:
    return isinstance(value, number_types) and not isinstance(value, bool)


def read_bus_settings(
    delivery: NodeConfigVerdict, header_pins: tuple[int, ...], can_write_board_settings: bool
) -> BusSettings | None:
    """None when the leader names no board settings, and the boot file is then left alone."""
    settings = delivery.body.get("boardSettings")
    if settings is None:
        return None
    if not isinstance(settings, dict):
        raise SettingsRefused("boardSettings is not an object")
    refuse_unknown_fields("boardSettings", settings, BOARD_SETTINGS_FIELDS)
    if not can_write_board_settings:
        raise SettingsRefused("this agent has no helper that can write its boot settings")
    if not is_request_id(delivery.command_id):
        raise SettingsRefused("the configuration's id cannot name a request to the helper")
    is_i2c_on, one_wire_pin = settings.get("isI2cOn"), settings.get("oneWirePin")
    if not isinstance(is_i2c_on, bool):
        raise SettingsRefused("boardSettings isI2cOn is not true or false")
    refuse_unusable_one_wire_pin(one_wire_pin, is_i2c_on, header_pins)
    return BusSettings(is_i2c_on, one_wire_pin)


def refuse_unusable_one_wire_pin(
    one_wire_pin, is_i2c_on: bool, header_pins: tuple[int, ...]
) -> None:
    if one_wire_pin is None:
        return
    if not is_number_of_type(one_wire_pin, (int,)) or one_wire_pin not in header_pins:
        raise SettingsRefused(
            f"1-wire pin {json.dumps(one_wire_pin)} is not a GPIO on this board's header"
        )
    if is_i2c_on and one_wire_pin in I2C_PINS:
        raise SettingsRefused(f"BCM {one_wire_pin} cannot carry both I2C and 1-wire")


def build_settings_document(
    delivery: NodeConfigVerdict,
    header_chip_label: str | None,
    bus_settings: BusSettings | None = None,
) -> dict:
    """The contract's camelCase settings as the agent.toml-shaped document the agent loads."""
    body = delivery.body
    gpio_section = build_gpio_section(body.get("lines"))
    if gpio_section["lines"]:
        gpio_section["chip_label"] = require_header_chip_label(header_chip_label)
    document = {
        "config_revision": delivery.revision,
        "config_id": delivery.command_id,
        "sensor": build_sensor_section(body.get("sensor")),
        "gpio": gpio_section,
        **build_deadman_entry(body),
    }
    if bus_settings is None:
        return document
    # A key of its own at the top: an older agent, after a rollback, skips one it does not know.
    return {**document, BOARD_SETTINGS_KEY: asdict(bus_settings)}


def build_deadman_entry(body: dict) -> dict:
    if contract.DEADMAN_FIELD not in body:
        return {}
    return {SAVED_DEADMAN_KEY: body[contract.DEADMAN_FIELD]}


def require_header_chip_label(header_chip_label: str | None) -> str:
    # With no lines the default label is kept, so empty settings match a bare agent's.
    if header_chip_label is None:
        raise SettingsRefused("this board has no 40-pin header GPIO chip the agent knows")
    return header_chip_label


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
        if not isinstance(sensor["sensorId"], str):
            raise SettingsRefused(f"sensor sensorId {json.dumps(sensor['sensorId'])} is not text")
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
        if not is_gpio_level(line.get("failsafe")):
            # No default: a heater or a fan failing on or off is the person's choice.
            raise SettingsRefused(f"BCM {line['pin']} needs a failsafe level of 0 or 1")
    return {
        "lines": [line["pin"] for line in lines],
        "failsafe": {str(line["pin"]): line["failsafe"] for line in lines},
    }


def is_gpio_level(value) -> bool:
    return is_number_of_type(value, (int,)) and value in GPIO_LEVELS


def refuse_unknown_fields(name: str, value: dict, known_fields: set[str]) -> None:
    unknown = sorted(set(value) - known_fields)
    if unknown:
        raise SettingsRefused(f"{name} has unknown fields: {', '.join(unknown)}")


def find_refused_pins(
    lines: list[dict],
    reserved_pins: dict[int, str],
    header_pins: tuple[int, ...] = tuple(HEADER_PINS),
) -> list[dict]:
    refused: list[dict] = []
    seen: set[int] = set()
    for line in lines:
        pin = line["pin"]
        reason = explain_pin_refusal(pin, reserved_pins, header_pins)
        if reason is None and pin in seen:
            reason = f"BCM {pin} is named by more than one line"
        seen.add(pin)
        if reason is not None:
            refused.append({"pin": pin, "reason": reason})
    return refused


def check_settings_would_start(
    document: dict, current_config: AgentConfig, is_simulated: bool
) -> tuple[SensorConfig, GpioConfig]:
    """Refused now, rather than saved and then refused at every start."""
    sensor, gpio = read_node_settings(document, os.environ)
    candidate = replace(current_config, sensor=sensor, gpio=gpio)
    refuse_real_hardware_in_a_virtual_environment(candidate, is_simulated)
    if sensor.kind == SIMULATED_SENSOR_KIND and not (
        candidate.is_virtual_environment or is_simulated
    ):
        raise ConfigError("a simulated sensor would feed invented readings to production's rules")
    return sensor, gpio


def read_saved_lines(path: str | Path) -> set[int]:
    """The lines the settings saved at `path` claim; none when there are none it can read."""
    try:
        document = json.loads(Path(path).read_text())
        return {int(pin) for pin in document["gpio"]["lines"]}
    # Whatever a missing, damaged or older file raises: it names no line this node can clear.
    except Exception:
        return set()


def record_removed_lines(document: dict, removed_lines: set[int]) -> dict:
    return {**document, REMOVED_LINES_KEY: sorted(removed_lines)}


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
    # The file is in place already: answering "not saved" would hide settings it boots into.
    try:
        descriptor = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except OSError as error:
        log.warning("saved the settings, but could not sync %s: %s", directory, error)
