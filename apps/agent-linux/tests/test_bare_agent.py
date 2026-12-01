"""A freshly installed agent: no settings file, no sensor, no relay line, until it is told."""

from __future__ import annotations

import argparse
import os

import pytest

from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import choose_config_source, find_optional_config_file
from tempestas_agent.agent import Agent, build_backends
from tempestas_agent.config import NO_SENSOR_KIND, ConfigError, load
from tempestas_agent.sensor import NoSensors

BARE_ENVIRONMENT = {
    "TEMPESTAS_NODE_ID": "bench",
    "MQTT_URL": "mqtt://127.0.0.1:1883",
    "MQTT_USERNAME": "bench",
    "MQTT_PASSWORD": "bench-password",
}


def load_bare_config():
    return load(None, environment=BARE_ENVIRONMENT)


def test_a_missing_optional_settings_file_starts_the_agent_bare(tmp_path):
    assert find_optional_config_file(str(tmp_path / "agent.toml")) is None


def test_an_optional_settings_file_that_exists_is_read(tmp_path):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n')
    assert find_optional_config_file(str(settings_file)) == str(settings_file)


# Starting bare would quietly drop the sensor and lines the file names.
@pytest.mark.skipif(os.geteuid() == 0, reason="root reads through any mode")
def test_a_settings_file_the_agent_cannot_reach_is_refused(tmp_path):
    locked_directory = tmp_path / "locked"
    locked_directory.mkdir()
    (locked_directory / "agent.toml").write_text('node_id = "bench"\n')
    locked_directory.chmod(0)
    try:
        with pytest.raises(ConfigError, match="cannot read"):
            find_optional_config_file(str(locked_directory / "agent.toml"))
    finally:
        locked_directory.chmod(0o700)


# A hand-deployed unit names its file with --config: a lost one must still stop the agent.
def test_a_named_settings_file_is_never_dropped(tmp_path):
    missing_file = str(tmp_path / "agent.toml")
    arguments = argparse.Namespace(config=missing_file, config_if_present=None, saved_config=None)
    assert choose_config_source(arguments).path_to_load == missing_file


@pytest.mark.parametrize("sensor_table", ["[sensor]\n", '[sensor]\nkind = ""\n'])
def test_an_empty_or_blank_sensor_kind_is_refused(tmp_path, sensor_table):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n' + sensor_table)
    with pytest.raises(ConfigError, match="kind"):
        load(settings_file, environment={})


def test_the_environment_can_name_the_kind_a_sensor_table_leaves_out(tmp_path):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n[sensor]\nsensor_id = "sim-0"\n')
    config = load(settings_file, environment={"TEMPESTAS_SENSOR_KIND": "simulated"})
    assert config.sensor.kind == "simulated"


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads through any mode")
def test_a_settings_file_the_agent_cannot_read_is_a_config_error(tmp_path):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n')
    settings_file.chmod(0)
    with pytest.raises(ConfigError, match="cannot read"):
        load(settings_file, environment={})


def test_a_sensor_table_with_no_kind_is_refused(tmp_path):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n[sensor]\nsensor_id = "scd4x-0"\n')
    with pytest.raises(ConfigError, match="needs a kind"):
        load(settings_file, environment={})


def test_the_environment_alone_names_the_node_and_its_broker():
    config = load_bare_config()
    assert config.node_id == "bench"
    assert config.mqtt.username == "bench"


# An SCD4x is only read once someone says the node has one.
def test_a_bare_agent_has_no_sensor_and_no_relay_line():
    config = load_bare_config()
    assert config.sensor.kind == NO_SENSOR_KIND
    assert config.has_gpio is False


def test_a_bare_agent_builds_no_sensor_even_when_simulated():
    for is_simulated in (False, True):
        sensor, gpio = build_backends(load_bare_config(), is_simulated=is_simulated)
        assert isinstance(sensor, NoSensors)
        assert sensor.sensors() == []
        assert sensor.read_all() == []
        gpio.close()


def test_a_bare_agent_announces_no_sensor_and_no_gpio():
    agent = Agent(load_bare_config(), None, NoSensors(), gpio_backends.NoGpio())
    capabilities = agent.build_capabilities()
    assert capabilities["sensors"] == []
    assert "gpio" not in capabilities


def test_no_sensors_says_so_in_the_start_log():
    assert NoSensors().describe() == "no sensor configured"
