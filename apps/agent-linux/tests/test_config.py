"""Configuration, and the things it refuses to start with."""

from __future__ import annotations

import pytest

from tempestas_agent.config import ConfigError, load, refuse_real_hardware_in_a_virtual_environment


def write_config(tmp_path, body: str):
    path = tmp_path / "agent.toml"
    path.write_text(body)
    return path


def test_node_id_is_required(tmp_path):
    # Guessing a slug would put this node on somebody else's topics.
    with pytest.raises(ConfigError, match="node_id"):
        load(write_config(tmp_path, "kind = 'rpi'\n"), environment={})


def test_env_overrides_the_file(tmp_path):
    path = write_config(tmp_path, 'node_id = "from-file"\n')
    assert load(path, environment={"TEMPESTAS_NODE_ID": "from-env"}).node_id == "from-env"


def test_no_lines_means_no_gpio(tmp_path):
    config = load(write_config(tmp_path, 'node_id = "bench"\n'), environment={})
    assert config.gpio.lines == ()
    assert config.has_gpio is False


# A line nobody has decided about, on a board where one of them is a propane burner.
def test_every_managed_line_needs_a_failsafe_level(tmp_path):
    body = 'node_id = "bench"\n[gpio]\nlines = [16, 20]\n[gpio.failsafe]\n16 = 1\n'
    with pytest.raises(ConfigError, match="failsafe"):
        load(write_config(tmp_path, body), environment={})


def test_a_failsafe_for_an_unmanaged_line_is_refused(tmp_path):
    body = 'node_id = "bench"\n[gpio]\nlines = [16]\n[gpio.failsafe]\n16 = 1\n20 = 1\n'
    with pytest.raises(ConfigError, match="not managed"):
        load(write_config(tmp_path, body), environment={})


def test_a_fully_declared_gpio_config_loads(tmp_path):
    body = 'node_id = "bench"\n[gpio]\nlines = [16]\n[gpio.failsafe]\n16 = 1\n'
    config = load(write_config(tmp_path, body), environment={})
    assert config.has_gpio is True
    assert config.gpio.failsafe == {16: 1}


def test_an_unknown_sensor_kind_is_refused(tmp_path):
    body = 'node_id = "bench"\n[sensor]\nkind = "guesswork"\n'
    with pytest.raises(ConfigError, match="sensor.kind"):
        load(write_config(tmp_path, body), environment={})


def test_a_pointlessly_fast_sample_interval_is_refused(tmp_path):
    # The SCD4x produces a reading every 5 s; asking faster returns the same one.
    body = 'node_id = "bench"\n[sensor]\nkind = "scd4x"\nsample_interval_s = 1\n'
    with pytest.raises(ConfigError, match="sample_interval_s"):
        load(write_config(tmp_path, body), environment={})


def test_mqtt_url_is_split_into_host_and_port(tmp_path):
    body = 'node_id = "bench"\n[mqtt]\nurl = "mqtt://192.168.2.70:1884"\n'
    config = load(write_config(tmp_path, body), environment={})
    assert (config.mqtt.host, config.mqtt.port) == ("192.168.2.70", 1884)


def test_refuses_an_mqtt_password_in_the_config_file(tmp_path):
    body = 'node_id = "bench"\n[mqtt]\npassword = "in-the-wrong-place"\n'
    with pytest.raises(ConfigError, match="MQTT_PASSWORD"):
        load(write_config(tmp_path, body), environment={})


def test_reads_the_mqtt_credential_from_the_environment(tmp_path):
    environment = {"MQTT_USERNAME": "bench", "MQTT_PASSWORD": "from-agent-env"}
    config = load(write_config(tmp_path, 'node_id = "bench"\n'), environment=environment)
    assert (config.mqtt.username, config.mqtt.password) == ("bench", "from-agent-env")


PROBES = """node_id = "pumphouse"
[sensor]
kind = "ds18b20"
[[sensor.probes]]
rom = "28-0000000000A1"
sensor_id = "pipes"
[[sensor.probes]]
rom = "28-0000000000b2"
sensor_id = "air"
"""


class TestProbes:
    def test_probes_load_in_order_with_roms_lowercased(self, tmp_path):
        config = load(write_config(tmp_path, PROBES), environment={})
        assert [(probe.rom, probe.sensor_id) for probe in config.sensor.probes] == [
            ("28-0000000000a1", "pipes"),
            ("28-0000000000b2", "air"),
        ]

    def test_a_ds18b20_node_needs_at_least_one_probe(self, tmp_path):
        body = 'node_id = "pumphouse"\n[sensor]\nkind = "ds18b20"\n'
        with pytest.raises(ConfigError, match="at least one"):
            load(write_config(tmp_path, body), environment={})

    # Ignored probes would be a pumphouse nobody is measuring.
    def test_probes_on_another_kind_are_refused(self, tmp_path):
        body = PROBES.replace('kind = "ds18b20"', 'kind = "scd4x"')
        with pytest.raises(ConfigError, match="only read for"):
            load(write_config(tmp_path, body), environment={})

    @pytest.mark.parametrize("rom", ["28-123", "10-0000000000a1", "pipes", ""])
    def test_a_malformed_rom_is_refused(self, tmp_path, rom):
        body = PROBES.replace("28-0000000000A1", rom)
        with pytest.raises(ConfigError, match="ROM id"):
            load(write_config(tmp_path, body), environment={})

    # It is an MQTT topic segment and the tail of a sensor:<node>/<id> source.
    @pytest.mark.parametrize("sensor_id", ["pipe probe", "a/b", "a+", "#", ""])
    def test_a_sensor_id_that_cannot_be_a_topic_segment_is_refused(self, tmp_path, sensor_id):
        body = PROBES.replace('"pipes"', f'"{sensor_id}"')
        with pytest.raises(ConfigError, match="sensor_id"):
            load(write_config(tmp_path, body), environment={})

    # Two probes under one name alternate as one sensor; one probe under two is counted twice.
    @pytest.mark.parametrize(
        ("old", "new", "field"),
        [('"air"', '"pipes"', "sensor_id"), ("28-0000000000b2", "28-0000000000a1", "rom")],
    )
    def test_duplicates_are_refused(self, tmp_path, old, new, field):
        with pytest.raises(ConfigError, match=f"repeats a {field}"):
            load(write_config(tmp_path, PROBES.replace(old, new)), environment={})


def test_a_node_is_production_unless_told_otherwise(tmp_path):
    config = load(write_config(tmp_path, 'node_id = "bench"\n'), environment={})
    assert config.environment == "production"
    assert config.is_virtual_environment is False


# Blank reads as production, as on the server.
@pytest.mark.parametrize("blank", ["", "  "])
def test_a_blank_environment_is_production(tmp_path, blank):
    path = write_config(tmp_path, f'node_id = "bench"\nenvironment = "{blank}"\n')
    assert load(path, environment={"TEMPESTAS_ENVIRONMENT": blank}).environment == "production"


# A blank setting must never turn a virtual agent with real lines into a production one.
@pytest.mark.parametrize("blank", ["", "  "])
def test_a_blank_setting_leaves_the_file_name_in_charge(tmp_path, blank):
    path = write_config(tmp_path, virtual_with_relays())
    config = load(path, environment={"TEMPESTAS_ENVIRONMENT": blank})
    assert config.environment == "staging"
    with pytest.raises(ConfigError, match="would drive real relays"):
        refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


def test_the_environment_setting_names_the_environment_over_the_file(tmp_path):
    path = write_config(tmp_path, 'node_id = "bench"\nenvironment = "production"\n')
    config = load(path, environment={"TEMPESTAS_ENVIRONMENT": "staging"})
    assert config.environment == "staging"
    assert config.is_virtual_environment is True


# A name read as another would lose, or misplace, the refusal of real hardware below.
@pytest.mark.parametrize("name", ["Production", "layout trial", "214-pr", "a" * 33])
def test_an_invalid_name_is_refused(tmp_path, name):
    path = write_config(tmp_path, f'node_id = "bench"\nenvironment = "{name}"\n')
    with pytest.raises(ConfigError, match="is not an environment name"):
        load(path, environment={})


def virtual_with_relays(name: str = "staging") -> str:
    return (
        f'node_id = "bench"\nenvironment = "{name}"\n[gpio]\nlines = [5]\n[gpio.failsafe]\n5 = 1\n'
    )


def test_a_virtual_agent_refuses_relays_it_would_drive_through_a_real_chip(tmp_path):
    config = load(
        write_config(tmp_path, virtual_with_relays() + '[sensor]\nkind = "simulated"\n'), {}
    )
    with pytest.raises(
        ConfigError,
        match='virtual environment "staging", and its gpio.lines would drive real relays',
    ):
        refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


# Only the exact name production is real, so a real machine misnamed this way fails safe.
def test_a_real_agent_misnamed_prod_refuses_its_gpio(tmp_path):
    config = load(
        write_config(tmp_path, virtual_with_relays("prod") + '[sensor]\nkind = "simulated"\n'), {}
    )
    with pytest.raises(
        ConfigError, match='virtual environment "prod", and its gpio.lines would drive real relays'
    ):
        refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


def test_a_virtual_agent_refuses_a_real_sensor(tmp_path):
    body = (
        'node_id = "bench"\nenvironment = "layout-trial"\n[world]\nurl = "http://127.0.0.1:7100"\n'
        '[sensor]\nkind = "scd4x"\n'
    )
    config = load(write_config(tmp_path, body), environment={})
    with pytest.raises(ConfigError, match='sensor.kind = "scd4x" reads real hardware'):
        refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


def test_a_virtual_agent_on_the_shared_world_starts(tmp_path):
    body = (
        virtual_with_relays() + '[world]\nurl = "http://127.0.0.1:7100"\n[sensor]\nkind = "world"\n'
    )
    config = load(write_config(tmp_path, body), environment={})
    refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


def test_a_simulated_virtual_agent_starts_whatever_its_file_says(tmp_path):
    config = load(write_config(tmp_path, virtual_with_relays()), environment={})
    refuse_real_hardware_in_a_virtual_environment(config, is_simulated=True)


def test_a_production_node_keeps_its_real_hardware(tmp_path):
    config = load(write_config(tmp_path, virtual_with_relays("production")), environment={})
    refuse_real_hardware_in_a_virtual_environment(config, is_simulated=False)


WORLD_SENSORS = (
    '[sensor]\nkind = "world"\n[world]\nurl = "http://127.0.0.1:7100"\n'
    'sensors = [{ sensor_id = "pipes", kind = "ds18b20", position = "shed-pi-pipes", '
    'metrics = ["temperature"] }]\n'
)


def test_a_node_simulated_from_a_snapshot_names_each_sensor_and_where_it_reads(tmp_path):
    config = load(write_config(tmp_path, 'node_id = "shed-pi"\n' + WORLD_SENSORS), environment={})

    [placement] = config.world.sensors
    assert (placement.sensor_id, placement.kind, placement.position, placement.metrics) == (
        "pipes",
        "ds18b20",
        "shed-pi-pipes",
        ("temperature",),
    )


def test_without_world_sensors_the_one_world_sensor_reads_its_position(tmp_path):
    body = 'node_id = "bench"\n[sensor]\nkind = "world"\n[world]\nurl = "http://127.0.0.1:7100"\n'
    assert load(write_config(tmp_path, body), environment={}).world.sensors is None


def test_an_empty_list_of_world_sensors_is_a_sensorless_node(tmp_path):
    body = (
        'node_id = "bench"\n[sensor]\nkind = "world"\n'
        '[world]\nurl = "http://127.0.0.1:7100"\nsensors = []\n'
    )
    assert load(write_config(tmp_path, body), environment={}).world.sensors == ()


def test_world_sensors_are_refused_beside_a_real_sensor(tmp_path):
    body = 'node_id = "bench"\n' + WORLD_SENSORS.replace('kind = "world"', 'kind = "scd4x"', 1)
    with pytest.raises(ConfigError, match="world.sensors is only read"):
        load(write_config(tmp_path, body), environment={})


@pytest.mark.parametrize(
    ("entry", "message"),
    [
        ('{ sensor_id = "bad id", position = "x", metrics = ["temperature"] }', "sensor_id"),
        ('{ sensor_id = "pipes", metrics = ["temperature"] }', "position"),
        ('{ sensor_id = "pipes", position = "x", metrics = [] }', "metrics"),
        ('{ sensor_id = "pipes", position = "x", metrics = ["pressure"] }', "metrics"),
    ],
)
def test_a_world_sensor_that_could_not_be_read_is_refused(tmp_path, entry, message):
    body = (
        'node_id = "bench"\n[sensor]\nkind = "world"\n'
        f'[world]\nurl = "http://127.0.0.1:7100"\nsensors = [{entry}]\n'
    )
    with pytest.raises(ConfigError, match=message):
        load(write_config(tmp_path, body), environment={})


def test_a_repeated_world_sensor_is_refused(tmp_path):
    entry = '{ sensor_id = "air", position = "x", metrics = ["temperature"] }'
    body = (
        'node_id = "bench"\n[sensor]\nkind = "world"\n'
        f'[world]\nurl = "http://127.0.0.1:7100"\nsensors = [{entry}, {entry}]\n'
    )
    with pytest.raises(ConfigError, match="repeats"):
        load(write_config(tmp_path, body), environment={})


def test_a_virtual_agent_reads_the_worlds_clock_url_from_its_file(tmp_path):
    body = 'node_id = "bench"\nenvironment = "sandbox"\n[clock]\nurl = "http://127.0.0.1:7100"\n'
    assert load(write_config(tmp_path, body), environment={}).clock_url == "http://127.0.0.1:7100"


def test_the_clock_setting_names_the_world_over_the_file(tmp_path):
    body = 'node_id = "bench"\nenvironment = "sandbox"\n[clock]\nurl = "http://file:7100"\n'
    config = load(write_config(tmp_path, body), {"TEMPESTAS_CLOCK_URL": "http://env:7100"})
    assert config.clock_url == "http://env:7100"


def test_no_clock_url_means_the_hosts_clock(tmp_path):
    config = load(write_config(tmp_path, 'node_id = "bench"\n'), {"TEMPESTAS_CLOCK_URL": " "})
    assert config.clock_url is None


# Command lifetimes and the dead-man are safety code; a clock that can jump never reaches a relay.
@pytest.mark.parametrize(
    ("file_body", "process_environment"),
    [
        ('node_id = "bench"\n[clock]\nurl = "http://127.0.0.1:7100"\n', {}),
        ('node_id = "bench"\n', {"TEMPESTAS_CLOCK_URL": "http://127.0.0.1:7100"}),
        (
            'node_id = "bench"\nenvironment = "production"\n',
            {"TEMPESTAS_CLOCK_URL": "http://127.0.0.1:7100"},
        ),
    ],
)
def test_a_production_agent_refuses_a_virtual_clock(tmp_path, file_body, process_environment):
    with pytest.raises(ConfigError, match="a production agent follows only its own clock"):
        load(write_config(tmp_path, file_body), environment=process_environment)
