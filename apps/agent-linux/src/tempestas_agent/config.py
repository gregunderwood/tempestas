"""Agent configuration: a TOML file or the leader's saved settings, with environment overrides."""

from __future__ import annotations

import json
import math
import os
import re
import tomllib
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from .board import BusSettings
from .board_requests import BOARD_SETTINGS_KEY
from .contract import PRODUCTION_ENVIRONMENT, is_environment_name, is_virtual_environment
from .ds18b20 import ROM_PATTERN, W1_ROOT
from .sensor import WorldSensorPlacement

DEFAULT_MQTT_PORT = 1883
URL_SCHEME_SEPARATOR = "://"
# An MQTT topic segment, narrower than MQTT allows so it also reads well in a log line.
SENSOR_ID_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+$")
# A bare install has no sensor until one is named.
NO_SENSOR_KIND = "none"
SENSOR_KINDS = (NO_SENSOR_KIND, "scd4x", "simulated", "world", "ds18b20")
HARDWARE_SENSOR_KINDS = ("scd4x", "ds18b20")
# The leader's settings are saved as JSON; anything else is agent.toml.
SAVED_SETTINGS_SUFFIX = ".json"
REMOVED_LINES_KEY = "removed_lines"
# Not deadman_s: an agent from before contract 1.7 reads that, and must run its default instead.
SAVED_DEADMAN_KEY = "leader_deadman_s"
DEFAULT_DEADMAN_S = 30.0
MIN_LEADER_DEADMAN_S = 30
MAX_LEADER_DEADMAN_S = 900
METRICS = ("temperature", "humidity", "co2")
# The SCD4x reads every 5 s; three DS18B20 conversions take most of 3 s.
MIN_SAMPLE_INTERVAL_S = 5
# The sample interval is the main loop's tick, which is also when the dead-man is checked.
MAX_SAMPLE_INTERVAL_S = 15
MAX_TEMPERATURE_OFFSET_C = 20
LOWEST_ALTITUDE_M = -500
HIGHEST_ALTITUDE_M = 9000


class ConfigError(ValueError):
    """A configuration that would be unsafe or ambiguous to run with."""


@dataclass(frozen=True)
class MqttConfig:
    url: str = "mqtt://127.0.0.1:1883"
    username: str | None = None
    password: str | None = None
    keepalive_s: int = 30

    @property
    def host(self) -> str:
        return self._authority.split(":")[0]

    @property
    def port(self) -> int:
        authority = self._authority
        return int(authority.split(":")[1]) if ":" in authority else DEFAULT_MQTT_PORT

    @property
    def _authority(self) -> str:
        return self.url.split(URL_SCHEME_SEPARATOR, 1)[-1]


@dataclass(frozen=True)
class ProbeConfig:
    """One DS18B20, named by the ROM id it carries rather than by bus order."""

    rom: str
    sensor_id: str


@dataclass(frozen=True)
class SensorConfig:
    kind: str = NO_SENSOR_KIND
    sensor_id: str = "scd4x-0"
    bus: int = 1
    address: int = 0x62
    sample_interval_s: float = 10.0
    temperature_offset_c: float | None = None
    altitude_m: int | None = None
    co2_min_ppm: int = 300
    co2_max_ppm: int = 5000
    automatic_self_calibration: bool = False
    co2_max_change_ppm_per_min: float = 400.0
    probes: tuple[ProbeConfig, ...] = ()
    w1_root: str = W1_ROOT
    temperature_max_change_c_per_min: float = 10.0


@dataclass(frozen=True)
class GpioConfig:
    lines: tuple[int, ...] = ()
    # By label, never number: /dev/gpiochip4 is a symlink on a Pi 4 and a real chip on a Pi 5.
    chip_label: str = "pinctrl-bcm2711"
    # Lives on the node, because when the server is gone there is nobody to ask what safe means.
    failsafe: dict[int, int] = field(default_factory=dict)


@dataclass(frozen=True)
class WorldConfig:
    """The shared greenhouse simulator; `url` unset means a real node."""

    url: str | None = None
    position: str = "entrance"
    # None means the one sensor at `position`; a list, even empty, names every sensor the node has.
    sensors: tuple[WorldSensorPlacement, ...] | None = None


@dataclass(frozen=True)
class AgentConfig:
    node_id: str
    kind: str = "rpi"
    mqtt: MqttConfig = field(default_factory=MqttConfig)
    sensor: SensorConfig = field(default_factory=SensorConfig)
    gpio: GpioConfig = field(default_factory=GpioConfig)
    world: WorldConfig = field(default_factory=WorldConfig)
    deadman_s: float = DEFAULT_DEADMAN_S
    environment: str = PRODUCTION_ENVIRONMENT
    # Set only when the settings came from the leader; agent.toml and a bare start have none.
    config_revision: int | None = None
    # The id of the leader's command those settings came in, so a leader knows they are its own.
    config_id: str | None = None
    # The world whose clock a virtual environment follows; unset means the host's clock.
    clock_url: str | None = None
    # Lines the settings before these claimed and these do not: their retained state is cleared.
    removed_lines: tuple[int, ...] = ()
    # The buses the leader chose with those settings; None when it named none.
    bus_settings: BusSettings | None = None

    @property
    def has_gpio(self) -> bool:
        return len(self.gpio.lines) > 0

    @property
    def is_virtual_environment(self) -> bool:
        return is_virtual_environment(self.environment)


def load(path: str | Path | None = None, environment: dict[str, str] | None = None) -> AgentConfig:
    """Load from TOML then apply environment overrides."""
    process_environment = os.environ if environment is None else environment
    document = _read_document(path) if path is not None else {}

    node_id = _read_node_id(document, process_environment)
    mqtt = _read_mqtt(document.get("mqtt", {}), process_environment)
    sensor = _read_sensor(document.get("sensor"), process_environment)
    _validate_sensor(sensor)
    world = _read_world(document.get("world", {}), process_environment)
    if sensor.kind == "world" and not world.url:
        raise ConfigError('sensor.kind = "world" needs world.url (or TEMPESTAS_WORLD_URL)')
    if world.sensors is not None and sensor.kind != "world":
        raise ConfigError(
            f'world.sensors is only read for sensor.kind "world", not "{sensor.kind}"'
        )
    gpio = _read_gpio(document.get("gpio", {}))
    environment_name = _read_environment_name(document, process_environment)
    clock_url = _read_clock_url(document.get("clock", {}), process_environment)
    refuse_a_virtual_clock_in_production(environment_name, clock_url)

    return AgentConfig(
        node_id=node_id,
        kind=document.get("kind", AgentConfig.kind),
        mqtt=mqtt,
        sensor=sensor,
        gpio=gpio,
        world=world,
        deadman_s=_read_deadman(path, document),
        environment=environment_name,
        config_revision=_read_config_revision(path, document),
        config_id=_read_config_id(path, document),
        clock_url=clock_url,
        removed_lines=_read_removed_lines(path, document),
        bus_settings=_read_bus_settings(path, document),
    )


def _is_saved_settings_file(path: str | Path | None) -> bool:
    return path is not None and Path(path).suffix == SAVED_SETTINGS_SUFFIX


def _read_deadman(path: str | Path | None, document: dict) -> float:
    if _is_saved_settings_file(path):
        return read_leader_deadman(document)
    return float(document.get("deadman_s", DEFAULT_DEADMAN_S))


def read_leader_deadman(document: dict) -> float:
    """The dead-man the leader chose, or the default when its settings name none."""
    if SAVED_DEADMAN_KEY not in document:
        return DEFAULT_DEADMAN_S
    deadman_s = document[SAVED_DEADMAN_KEY]
    is_whole_number = isinstance(deadman_s, int) and not isinstance(deadman_s, bool)
    if not is_whole_number or not MIN_LEADER_DEADMAN_S <= deadman_s <= MAX_LEADER_DEADMAN_S:
        raise ConfigError(
            f"the dead-man {json.dumps(deadman_s)} is not a whole number of seconds "
            f"from {MIN_LEADER_DEADMAN_S} to {MAX_LEADER_DEADMAN_S}"
        )
    return float(deadman_s)


def _read_config_revision(path: str | Path | None, document: dict) -> int | None:
    if not _is_saved_settings_file(path):
        return None
    revision = document.get("config_revision")
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
        raise ConfigError(f"the saved settings' config_revision {revision!r} is not a revision")
    return revision


def _read_config_id(path: str | Path | None, document: dict) -> str | None:
    if not _is_saved_settings_file(path):
        return None
    config_id = document.get("config_id")
    if config_id is not None and not isinstance(config_id, str):
        raise ConfigError(f"the saved settings' config_id {config_id!r} is not an id")
    return config_id


def _read_removed_lines(path: str | Path | None, document: dict) -> tuple[int, ...]:
    if not _is_saved_settings_file(path):
        return ()
    removed_lines = document.get(REMOVED_LINES_KEY, [])
    if not isinstance(removed_lines, list) or not all(
        isinstance(pin, int) and not isinstance(pin, bool) for pin in removed_lines
    ):
        raise ConfigError(f"the saved settings' {REMOVED_LINES_KEY} {removed_lines!r} are not pins")
    return tuple(removed_lines)


def _read_bus_settings(path: str | Path | None, document: dict) -> BusSettings | None:
    """Only reported on, never applied from here, so a damaged entry must not cost the lines."""
    if not _is_saved_settings_file(path):
        return None
    section = document.get(BOARD_SETTINGS_KEY)
    if not isinstance(section, dict):
        return None
    one_wire_pin = section.get("one_wire_pin")
    return BusSettings(
        is_i2c_on=section.get("is_i2c_on") is True,
        one_wire_pin=one_wire_pin if isinstance(one_wire_pin, int) else None,
    )


def read_node_settings(document: dict, environment) -> tuple[SensorConfig, GpioConfig]:
    """The sensor and lines a settings document names, read and checked as load() would."""
    sensor = _read_sensor(document.get("sensor"), environment)
    _validate_sensor(sensor)
    return sensor, _read_gpio(document.get("gpio", {}))


def refuse_real_hardware_in_a_virtual_environment(config: AgentConfig, is_simulated: bool) -> None:
    if not config.is_virtual_environment or is_simulated:
        return
    if config.has_gpio and not config.world.url:
        raise ConfigError(
            f'this agent is in the virtual environment "{config.environment}", and its gpio.lines '
            "would drive real relays: set world.url, or run with --simulated"
        )
    if config.sensor.kind in HARDWARE_SENSOR_KINDS:
        raise ConfigError(
            f'this agent is in the virtual environment "{config.environment}", and '
            f'sensor.kind = "{config.sensor.kind}" reads real hardware: use "world" or "simulated"'
        )


def refuse_a_virtual_clock_in_production(environment_name: str, clock_url: str | None) -> None:
    # Command lifetimes are safety code; a clock that can jump must never reach a real relay.
    if clock_url and not is_virtual_environment(environment_name):
        raise ConfigError(
            f'clock.url is set, and environment "{environment_name}" is real: '
            "a production agent follows only its own clock"
        )


def _read_clock_url(section: dict, process_environment) -> str | None:
    setting = process_environment.get("TEMPESTAS_CLOCK_URL", "").strip()
    return setting or str(section.get("url", "")).strip() or None


def _read_environment_name(document: dict, process_environment) -> str:
    # Stripped before choosing, so a blank setting never hides the file's name.
    setting = process_environment.get("TEMPESTAS_ENVIRONMENT", "").strip()
    name = setting or str(document.get("environment", "")).strip()
    if not name:
        return PRODUCTION_ENVIRONMENT
    # Never guessed from a typo, as the server does not guess either.
    if not is_environment_name(name):
        raise ConfigError(
            f'environment "{name}" is not an environment name: use lowercase letters, digits '
            "and hyphens, starting with a letter, at most 32 characters"
        )
    return name


def _read_setting(section: dict, defaults: type, key: str, convert: Callable = lambda value: value):
    value = section.get(key, getattr(defaults, key))
    try:
        return convert(value)
    except OverflowError as error:
        raise ConfigError(f"{key} is too large to be a number") from error


def _read_node_id(document: dict, environment) -> str:
    node_id = environment.get("TEMPESTAS_NODE_ID") or document.get("node_id")
    if not node_id:
        # A slug is a topic segment and an ACL subject; guessing one lands on another node's topics.
        raise ConfigError("node_id is required (TEMPESTAS_NODE_ID or node_id in the config file)")
    return node_id


def _read_mqtt(section: dict, environment) -> MqttConfig:
    # The config file is readable by the agent's user; the env file is 0600 root.
    if "password" in section:
        raise ConfigError(
            "mqtt.password is not read from the config file: "
            "set MQTT_PASSWORD in /etc/tempestas/agent.env"
        )
    return MqttConfig(
        url=environment.get("MQTT_URL") or _read_setting(section, MqttConfig, "url"),
        username=environment.get("MQTT_USERNAME") or section.get("username"),
        password=environment.get("MQTT_PASSWORD"),
        keepalive_s=_read_setting(section, MqttConfig, "keepalive_s", int),
    )


def _read_document(path: str | Path) -> dict:
    try:
        text = Path(path).read_text()
    except OSError as error:
        raise ConfigError(f"cannot read the settings file {path}: {error}") from error
    if _is_saved_settings_file(path):
        return _parse_saved_settings(path, text)
    return tomllib.loads(text)


def _parse_saved_settings(path: str | Path, text: str) -> dict:
    try:
        document = json.loads(text)
    except ValueError as error:
        raise ConfigError(f"the saved settings in {path} are not JSON: {error}") from error
    if not isinstance(document, dict):
        raise ConfigError(f"the saved settings in {path} are not a JSON object")
    return document


def _read_sensor(section: dict | None, environment) -> SensorConfig:
    kind = environment.get("TEMPESTAS_SENSOR_KIND") or _read_named_sensor_kind(section)
    section = section or {}

    def read(key: str, convert: Callable = lambda value: value):
        return _read_setting(section, SensorConfig, key, convert)

    return SensorConfig(
        kind=kind,
        sensor_id=read("sensor_id"),
        bus=read("bus", int),
        address=read("address", int),
        sample_interval_s=read("sample_interval_s", float),
        temperature_offset_c=read("temperature_offset_c"),
        altitude_m=read("altitude_m"),
        co2_min_ppm=read("co2_min_ppm", int),
        co2_max_ppm=read("co2_max_ppm", int),
        automatic_self_calibration=read("automatic_self_calibration", bool),
        co2_max_change_ppm_per_min=read("co2_max_change_ppm_per_min", float),
        probes=_parse_probes(section.get("probes", [])),
        w1_root=read("w1_root"),
        temperature_max_change_c_per_min=read("temperature_max_change_c_per_min", float),
    )


def _read_named_sensor_kind(section: dict | None) -> str:
    if section is None:
        return NO_SENSOR_KIND
    if "kind" not in section:
        raise ConfigError('[sensor] needs a kind: it no longer defaults to "scd4x"')
    return section["kind"]


def _validate_sensor(sensor: SensorConfig) -> None:
    if sensor.kind not in SENSOR_KINDS:
        kinds = ", ".join(f'"{kind}"' for kind in SENSOR_KINDS)
        raise ConfigError(f'sensor.kind must be one of {kinds}, not "{sensor.kind}"')
    if sensor.kind == "ds18b20" and not sensor.probes:
        raise ConfigError(
            'sensor.kind = "ds18b20" needs at least one [[sensor.probes]] '
            "with a rom and a sensor_id"
        )
    if sensor.probes and sensor.kind != "ds18b20":
        # An ignored pipe probe is a pumphouse nobody is measuring.
        raise ConfigError(f'sensor.probes is only read for kind "ds18b20", not "{sensor.kind}"')
    if sensor.co2_min_ppm >= sensor.co2_max_ppm:
        raise ConfigError(
            f"sensor.co2_min_ppm ({sensor.co2_min_ppm}) must be below "
            f"co2_max_ppm ({sensor.co2_max_ppm})"
        )
    if not isinstance(sensor.sensor_id, str) or not SENSOR_ID_PATTERN.match(sensor.sensor_id):
        raise ConfigError(
            f'sensor.sensor_id {sensor.sensor_id!r} must be letters, digits, "_", "." or "-"'
        )
    if not is_finite_between(
        sensor.sample_interval_s, MIN_SAMPLE_INTERVAL_S, MAX_SAMPLE_INTERVAL_S
    ):
        raise ConfigError(
            f"sensor.sample_interval_s must be from {MIN_SAMPLE_INTERVAL_S} s, below which these "
            f"sensors repeat themselves, to {MAX_SAMPLE_INTERVAL_S} s, beyond which the dead-man "
            "is checked too seldom"
        )
    if sensor.temperature_offset_c is not None and not is_finite_between(
        sensor.temperature_offset_c, -MAX_TEMPERATURE_OFFSET_C, MAX_TEMPERATURE_OFFSET_C
    ):
        raise ConfigError(
            f"sensor.temperature_offset_c must be within {MAX_TEMPERATURE_OFFSET_C} °C of zero"
        )
    if sensor.altitude_m is not None and not is_finite_between(
        sensor.altitude_m, LOWEST_ALTITUDE_M, HIGHEST_ALTITUDE_M
    ):
        raise ConfigError(
            f"sensor.altitude_m must be from {LOWEST_ALTITUDE_M} to {HIGHEST_ALTITUDE_M} m"
        )


def is_finite_between(value, lowest: float, highest: float) -> bool:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    # math.isfinite overflows on a huge int, and every int is finite.
    is_finite = isinstance(value, int) or math.isfinite(value)
    return is_finite and lowest <= value <= highest


def _read_world(section: dict, environment) -> WorldConfig:
    return WorldConfig(
        url=environment.get("TEMPESTAS_WORLD_URL") or section.get("url"),
        position=environment.get("TEMPESTAS_WORLD_POSITION")
        or _read_setting(section, WorldConfig, "position"),
        sensors=_parse_world_sensors(section["sensors"]) if "sensors" in section else None,
    )


def _parse_world_sensors(entries) -> tuple[WorldSensorPlacement, ...]:
    if not isinstance(entries, list):
        raise ConfigError("world.sensors must be a list of tables")
    sensors = tuple(_parse_world_sensor(index, entry) for index, entry in enumerate(entries))
    sensor_ids = [sensor.sensor_id for sensor in sensors]
    repeated = sorted({sensor_id for sensor_id in sensor_ids if sensor_ids.count(sensor_id) > 1})
    if repeated:
        raise ConfigError(f"world.sensors repeats a sensor_id: {repeated}")
    return sensors


def _parse_world_sensor(index: int, entry) -> WorldSensorPlacement:
    if not isinstance(entry, dict):
        raise ConfigError(f"world.sensors[{index}] must be a table")
    sensor_id = str(entry.get("sensor_id", "")).strip()
    position = str(entry.get("position", "")).strip()
    metrics = tuple(str(metric) for metric in entry.get("metrics", ()))
    if not SENSOR_ID_PATTERN.match(sensor_id):
        raise ConfigError(
            f'world.sensors[{index}].sensor_id "{sensor_id}" must be letters, digits, '
            '"_", "." or "-"'
        )
    if not position:
        raise ConfigError(f"world.sensors[{index}] needs the position it reads in the world")
    unknown_metrics = sorted(set(metrics) - set(METRICS))
    if not metrics or unknown_metrics:
        raise ConfigError(
            f"world.sensors[{index}].metrics must list some of {list(METRICS)}, not {list(metrics)}"
        )
    return WorldSensorPlacement(
        sensor_id=sensor_id,
        kind=str(entry.get("kind", "world")),
        position=position,
        metrics=metrics,
    )


def _read_gpio(section: dict) -> GpioConfig:
    lines = tuple(int(pin) for pin in section.get("lines", ()))
    failsafe = {int(pin): int(level) for pin, level in (section.get("failsafe") or {}).items()}
    unmanaged = sorted(set(failsafe) - set(lines))
    if unmanaged:
        raise ConfigError(f"gpio.failsafe names lines that are not managed: {unmanaged}")
    undecided = sorted(set(lines) - set(failsafe))
    if lines and undecided:
        # A line nobody has decided about, on a board where one of them is a propane burner.
        raise ConfigError(f"every managed line needs a gpio.failsafe level; missing: {undecided}")
    return GpioConfig(
        lines=lines,
        chip_label=_read_setting(section, GpioConfig, "chip_label"),
        failsafe=failsafe,
    )


def _parse_probes(entries) -> tuple[ProbeConfig, ...]:
    if not isinstance(entries, list):
        raise ConfigError("sensor.probes must be a list of [[sensor.probes]] tables")
    probes = tuple(_parse_probe(index, entry) for index, entry in enumerate(entries))
    _refuse_repeated_probe_fields(probes)
    return probes


def _parse_probe(index: int, entry) -> ProbeConfig:
    if not isinstance(entry, dict):
        raise ConfigError(f"sensor.probes[{index}] must be a table")
    rom = str(entry.get("rom", "")).strip().lower()
    sensor_id = str(entry.get("sensor_id", "")).strip()
    if not ROM_PATTERN.match(rom):
        raise ConfigError(
            f'sensor.probes[{index}].rom "{rom}" is not a DS18B20 ROM id like 28-0123456789ab '
            "(read it from /sys/bus/w1/devices/)"
        )
    if not SENSOR_ID_PATTERN.match(sensor_id):
        raise ConfigError(
            f'sensor.probes[{index}].sensor_id "{sensor_id}" must be letters, digits, '
            '"_", "." or "-"'
        )
    return ProbeConfig(rom=rom, sensor_id=sensor_id)


def _refuse_repeated_probe_fields(probes: tuple[ProbeConfig, ...]) -> None:
    # A repeated ROM publishes one probe twice; a repeated name merges two probes into one sensor.
    for field_name in ("rom", "sensor_id"):
        values = [getattr(probe, field_name) for probe in probes]
        repeated = sorted({value for value in values if values.count(value) > 1})
        if repeated:
            raise ConfigError(f"sensor.probes repeats a {field_name}: {repeated}")
