"""A freshly installed agent: no settings file, no sensor, no relay line, until it is told."""

from __future__ import annotations

from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import find_config_file
from tempestas_agent.agent import Agent, build_backends
from tempestas_agent.config import NO_SENSOR_KIND, load
from tempestas_agent.sensor import NoSensors

BARE_ENVIRONMENT = {
    "TEMPESTAS_NODE_ID": "bench",
    "MQTT_URL": "mqtt://127.0.0.1:1883",
    "MQTT_USERNAME": "bench",
    "MQTT_PASSWORD": "bench-password",
}


def load_bare_config():
    return load(None, environment=BARE_ENVIRONMENT)


def test_a_missing_settings_file_starts_the_agent_bare(tmp_path):
    assert find_config_file(str(tmp_path / "agent.toml")) is None


def test_a_settings_file_that_exists_is_read(tmp_path):
    settings_file = tmp_path / "agent.toml"
    settings_file.write_text('node_id = "bench"\n')
    assert find_config_file(str(settings_file)) == str(settings_file)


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
