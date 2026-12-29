"""Agent behaviour: capabilities, sampling, the dead-man, and the GPIO seam."""

from __future__ import annotations

import json
import math
from datetime import UTC, datetime, timedelta

import pytest

from tempestas_agent import contract
from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import announce
from tempestas_agent.agent import Agent, build_backends
from tempestas_agent.apt_installer import AptInstaller
from tempestas_agent.apt_release_store import AptReleaseStore
from tempestas_agent.config import AgentConfig, ConfigError, GpioConfig, ProbeConfig, SensorConfig
from tempestas_agent.release_layout import ReleaseLayout
from tempestas_agent.sensor import (
    Measurement,
    NoSensors,
    Reading,
    SensorAlarm,
    SensorInfo,
    SimulatedSensor,
    SingleSensor,
)

PUBLISH_QUEUED = 0
PUBLISH_NO_CONNECTION = 4


class FakeDelivery:
    def __init__(self, has_reached_broker: bool, rc: int = PUBLISH_QUEUED):
        self.has_reached_broker = has_reached_broker
        self.rc = rc

    def is_published(self) -> bool:
        if self.rc != PUBLISH_QUEUED:
            raise RuntimeError("Message publish failed")
        return self.has_reached_broker


class FakeClient:
    def __init__(self):
        self.published: list[tuple[str, dict, int, bool]] = []
        self.is_delivering = True
        self.publish_rc = PUBLISH_QUEUED

    def publish(self, topic, payload, qos=0, retain=False):
        # An empty payload is a retained clear, so it is recorded as None, not parsed.
        self.published.append((topic, json.loads(payload) if payload else None, qos, retain))
        return FakeDelivery(self.is_delivering, self.publish_rc)

    def topics(self):
        return [topic for topic, _, _, _ in self.published]

    def payloads(self):
        return [payload for _, payload, _, _ in self.published]


class FakeClock:
    def __init__(self, start_s: float = 1000.0):
        self.now_s = start_s

    def __call__(self):
        return self.now_s

    def advance(self, seconds):
        self.now_s += seconds


def make_agent(lines=(), failsafe=None, deadman_s=30.0):
    config = AgentConfig(
        node_id="bench",
        sensor=SensorConfig(kind="simulated", sensor_id="scd4x-v"),
        gpio=GpioConfig(lines=lines, failsafe=failsafe or {}),
        deadman_s=deadman_s,
    )
    gpio = gpio_backends.SimulatedGpio() if lines else gpio_backends.NoGpio()
    gpio.claim(lines, failsafe or {})
    clock = FakeClock()
    sensor = SingleSensor(
        SimulatedSensor(gpio=gpio),
        SensorInfo("scd4x-v", "scd4x", ("temperature", "humidity", "co2")),
    )
    agent = Agent(config, FakeClient(), sensor, gpio, clock=clock)
    return agent, clock


class TestCapabilities:
    # The Stage B property: with no gpio advertised, no pin on this node can ever be addressed.
    def test_a_sensor_only_node_advertises_no_gpio(self):
        agent, _ = make_agent(lines=())
        capabilities = agent.build_capabilities()
        assert "gpio" not in capabilities
        assert capabilities["sensors"][0]["sensorId"] == "scd4x-v"

    def test_a_node_with_lines_advertises_exactly_those_pins(self):
        agent, _ = make_agent(lines=(16, 20), failsafe={16: 1, 20: 1})
        assert agent.build_capabilities()["gpio"] == {"pins": [16, 20], "supportsReadback": True}

    def test_hello_carries_a_boot_id_so_a_reboot_is_detectable(self):
        agent, _ = make_agent()
        hello = agent.build_hello_payload()
        assert hello["bootId"].startswith("boot-")
        assert hello["schema"] == contract.SCHEMAS["hello"]
        # The dedupe of readings is scoped to this, so it must never be empty.
        assert len(hello["bootId"]) > len("boot-")

    # A server refuses any node whose hello names another environment than its own.
    def test_hello_names_the_environment_the_node_belongs_to(self):
        agent, _ = make_agent()
        assert agent.build_hello_payload()["environment"] == contract.PRODUCTION_ENVIRONMENT

    def test_hello_says_a_packaged_agent_updates_through_apt(self, monkeypatch, tmp_path):
        monkeypatch.setattr("tempestas_agent.agent.is_installed_from_a_package", lambda: True)
        agent, _ = make_agent()
        agent.installer = AptInstaller(AptReleaseStore(state=tmp_path))
        assert agent.build_hello_payload()["updatesThrough"] == contract.UpdatesThrough.APT

    def test_hello_says_a_packaged_agent_on_an_old_systemd_is_updated_by_hand(self, monkeypatch):
        monkeypatch.setattr("tempestas_agent.agent.is_installed_from_a_package", lambda: True)
        agent, _ = make_agent()
        assert agent.build_hello_payload()["updatesThrough"] == contract.UpdatesThrough.HAND

    def test_hello_says_an_agent_on_a_release_layout_updates_through_bundles(self, tmp_path):
        agent, _ = make_agent()
        agent.layout = ReleaseLayout(tmp_path)
        assert agent.build_hello_payload()["updatesThrough"] == contract.UpdatesThrough.BUNDLE

    def test_hello_says_a_checkout_is_updated_by_hand(self):
        agent, _ = make_agent()
        assert agent.build_hello_payload()["updatesThrough"] == contract.UpdatesThrough.HAND


class TestProbeNode:
    """The pumphouse: one node, several DS18B20s, each its own sensor."""

    def _agent(self, tmp_path):
        for rom, millidegrees in (("28-0000000000a1", 3125), ("28-0000000000b2", 5500)):
            (tmp_path / rom).mkdir()
            (tmp_path / rom / "w1_slave").write_text(
                "72 01 4b 46 7f ff 0e 10 57 : crc=57 YES\n"
                f"72 01 4b 46 7f ff 0e 10 57 t={millidegrees}\n"
            )
        config = AgentConfig(
            node_id="pumphouse",
            sensor=SensorConfig(
                kind="ds18b20",
                probes=(
                    ProbeConfig("28-0000000000a1", "pipes"),
                    ProbeConfig("28-0000000000b2", "air"),
                ),
                w1_root=str(tmp_path),
            ),
        )
        sensor, gpio = build_backends(config, is_simulated=False)
        return Agent(config, FakeClient(), sensor, gpio)

    def test_each_probe_is_announced_with_temperature_only(self, tmp_path):
        sensors = self._agent(tmp_path).build_capabilities()["sensors"]
        assert [(sensor["sensorId"], sensor["kind"], sensor["metrics"]) for sensor in sensors] == [
            ("pipes", "ds18b20", ["temperature"]),
            ("air", "ds18b20", ["temperature"]),
        ]

    def test_each_sample_names_its_own_probe(self, tmp_path):
        agent = self._agent(tmp_path)
        payloads = [
            agent.build_sample_payload(sensor_id, reading)
            for sensor_id, reading in agent.sensor.read_all()
        ]
        assert [
            (payload["sensor"], payload["measurements"]["tempC"]["value"]) for payload in payloads
        ] == [
            ("pipes", 3.12),
            ("air", 5.5),
        ]
        assert payloads[0]["measurements"]["humidityPct"]["valid"] is False
        assert payloads[1]["seq"] == payloads[0]["seq"] + 1


class TestSampling:
    def test_sequence_numbers_increment_so_duplicates_are_detectable(self):
        agent, _ = make_agent()
        [(sensor_id, reading)] = agent.sensor.read_all()
        first = agent.build_sample_payload(sensor_id, reading)["seq"]
        second = agent.build_sample_payload(sensor_id, reading)["seq"]
        assert second == first + 1

    def test_an_invalid_co2_crosses_the_wire_as_null_with_a_reason(self):
        agent, _ = make_agent()
        reading = Reading(
            co2_ppm=Measurement(None, False, "ppm", "ZERO_READING"),
            temperature_c=Measurement(21.5, True, "C"),
            humidity_pct=Measurement(55.0, True, "%"),
        )
        payload = agent.build_sample_payload("scd4x-v", reading)
        assert payload["measurements"]["co2Ppm"] == {
            "value": None,
            "valid": False,
            "unit": "ppm",
            "reason": "ZERO_READING",
        }
        # A bad CO2 does not invalidate a good temperature.
        assert payload["measurements"]["tempC"]["value"] == 21.5
        assert payload["sensorStatus"]["ok"] is True

    def test_a_refused_probe_says_so_in_its_sensor_status(self):
        agent, _ = make_agent()
        reading = Reading(
            co2_ppm=Measurement(None, False, "ppm", "NOT_MEASURED"),
            temperature_c=Measurement(None, False, "C", "PROBE_MISSING"),
            humidity_pct=Measurement(None, False, "%", "NOT_MEASURED"),
        )
        payload = agent.build_sample_payload("pipes", reading)
        assert payload["measurements"]["tempC"] == {
            "value": None,
            "valid": False,
            "unit": "C",
            "reason": "PROBE_MISSING",
        }
        assert payload["sensorStatus"]["ok"] is False
        assert payload["sensorStatus"]["lastSuccessTs"] is None


class AlarmingSensors(NoSensors):
    def __init__(self, alarms: list[SensorAlarm]):
        self.alarms = alarms

    def take_alarms(self) -> list[SensorAlarm]:
        alarms, self.alarms = self.alarms, []
        return alarms


class TestSensorAlarms:
    def test_a_raised_alarm_is_critical_and_a_cleared_one_is_info(self):
        agent, _ = make_agent()
        agent.sensor = AlarmingSensors(
            [
                SensorAlarm(contract.AlarmCode.I2C_NACK, "3 failed reads"),
                SensorAlarm(contract.AlarmCode.I2C_NACK, "reading again", is_cleared=True),
            ]
        )

        agent.publish_sensor_alarms()

        alarms = [
            (topic, payload["code"], payload["severity"], payload["message"])
            for topic, payload, _, _ in agent.client.published
        ]
        assert alarms == [
            ("tempestas/v1/node/bench/alarm", "I2C_NACK", "critical", "3 failed reads"),
            ("tempestas/v1/node/bench/alarm", "I2C_NACK", "info", "reading again"),
        ]

    def test_an_alarm_is_published_once(self):
        agent, _ = make_agent()
        agent.sensor = AlarmingSensors([SensorAlarm(contract.AlarmCode.I2C_NACK, "3 failed reads")])

        agent.publish_sensor_alarms()
        agent.publish_sensor_alarms()

        assert len(agent.client.published) == 1


class TestGpioSeam:
    # A write to a node with no GPIO is a programming error and has to be loud.
    def test_a_sensor_only_node_refuses_to_drive_a_pin(self):
        agent, _ = make_agent(lines=())
        result = agent.on_command(_command(), is_retained=False)
        assert result["ok"] is False
        assert result["lines"][0]["readback"] is None
        assert "no GPIO configured" in result["lines"][0]["error"]

    def test_a_node_with_lines_drives_and_reads_back(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.bound_controller = "ctl"
        result = agent.on_command(_command(issuedBy="ctl"), is_retained=False)
        assert result["ok"] is True
        assert result["lines"] == [{"pin": 16, "requested": 0, "readback": 0, "ok": True}]

    def test_a_refused_command_produces_no_result_at_all(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.bound_controller = "ctl"
        assert agent.on_command(_command(issuedBy="someone-else"), is_retained=False) is None

    def test_an_unwritten_line_reads_back_unknown(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        assert agent.gpio.level(16) is None


class TestDeadman:
    def test_does_not_trip_before_the_first_heartbeat(self):
        agent, clock = make_agent(deadman_s=30)
        clock.advance(600)
        assert agent.check_deadman() is False

    def test_trips_when_the_heartbeats_stop(self):
        agent, clock = make_agent(lines=(16,), failsafe={16: 1}, deadman_s=30)
        agent.on_heartbeat(_heartbeat())
        agent.gpio.write(16, 0)  # energised

        clock.advance(31)
        assert agent.check_deadman() is True
        # It drove the line to its declared safe level with no server involved.
        assert agent.gpio.level(16) == 1
        assert any(
            payload.get("code") == contract.AlarmCode.DEADMAN_TRIPPED
            for payload in agent.client.payloads()
        )

    def test_does_not_trip_while_heartbeats_keep_arriving(self):
        agent, clock = make_agent(deadman_s=30)
        for _heartbeat_number in range(5):
            agent.on_heartbeat(_heartbeat())
            clock.advance(20)
            assert agent.check_deadman() is False

    def test_trips_once_and_then_clears_when_the_controller_returns(self):
        agent, clock = make_agent(deadman_s=30)
        agent.on_heartbeat(_heartbeat())
        clock.advance(31)
        assert agent.check_deadman() is True
        assert agent.check_deadman() is False  # already tripped: no alarm storm

        agent.on_heartbeat(_heartbeat())
        assert agent.is_deadman_tripped is False
        assert any(
            payload.get("code") == contract.AlarmCode.DEADMAN_CLEARED
            for payload in agent.client.payloads()
        )

    def test_a_longer_deadman_holds_the_lines_past_the_default(self):
        agent, clock = make_agent(lines=(5,), failsafe={5: 1}, deadman_s=600)
        agent.on_heartbeat(_heartbeat())
        agent.gpio.write(5, 0)

        clock.advance(599)
        assert agent.check_deadman() is False
        assert agent.gpio.level(5) == 0

        clock.advance(1)
        assert agent.check_deadman() is True
        assert agent.gpio.level(5) == 1

    @pytest.mark.parametrize(("deadman_s", "reported"), [(30.0, 30), (45.5, 45.5), (600.0, 600)])
    def test_hello_reports_the_deadman_it_runs(self, deadman_s, reported):
        agent, _ = make_agent(deadman_s=deadman_s)
        assert agent.build_hello_payload()["deadManS"] == reported

    # agent.toml may hold inf, and a hello of Infinity is not JSON to the server.
    @pytest.mark.parametrize("deadman_s", [math.inf, math.nan])
    def test_hello_stays_readable_with_a_deadman_json_cannot_carry(self, deadman_s):
        agent, _ = make_agent(deadman_s=deadman_s)
        hello = agent.build_hello_payload()
        assert hello["deadManS"] is None
        json.dumps(hello, allow_nan=False)

    def test_binds_to_the_controller_that_heartbeats(self):
        agent, _ = make_agent()
        agent.on_heartbeat(_heartbeat(controller="nestjs-99"))
        assert agent.bound_controller == "nestjs-99"

    def test_ignores_a_heartbeat_that_is_not_a_json_object(self):
        agent, _ = make_agent()
        agent.on_heartbeat(b"[]")
        assert agent.last_heartbeat_at is None


def _server_status(state: str) -> bytes:
    return json.dumps({"schema": "status/1", "state": state}).encode()


class TestServerStatus:
    def test_says_hello_again_when_the_server_comes_back_online(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.on_server_status(_server_status("offline"), is_retained=False)
        agent.on_server_status(_server_status("online"), is_retained=False)

        hellos = [
            (payload, qos, retain)
            for topic, payload, qos, retain in agent.client.published
            if topic == contract.build_hello_topic("bench")
        ]
        assert len(hellos) == 1
        hello, qos, retain = hellos[0]
        assert (qos, retain) == contract.QOS["hello"]
        assert hello["bootId"] == agent.boot_id
        assert hello["capabilities"]["gpio"]["pins"] == [16]

    def test_does_not_repeat_the_hello_for_the_retained_online_replayed_on_connect(self):
        agent, _ = make_agent()
        agent.on_server_status(_server_status("online"), is_retained=True)
        assert agent.client.published == []

    def test_going_offline_publishes_nothing_and_leaves_the_lines_alone(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.on_heartbeat(_heartbeat())
        agent.gpio.write(16, 0)
        agent.on_server_status(_server_status("offline"), is_retained=False)
        assert agent.client.published == []
        assert agent.gpio.level(16) == 0

    def test_ignores_a_payload_that_is_not_json(self):
        agent, _ = make_agent()
        agent.on_server_status(b"not json", is_retained=False)
        assert agent.client.published == []


HELLO_REQUEST = json.dumps(
    {"schema": "helloRequest/1", "node": "server", "requestedBy": "nestjs-7"}
).encode()


class TestHelloRequest:
    def _hellos(self, agent):
        return [
            payload
            for topic, payload, _, _ in agent.client.published
            if topic == contract.build_hello_topic("bench")
        ]

    def test_says_hello_when_a_server_asks(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.on_hello_request(HELLO_REQUEST, is_retained=False)

        hellos = self._hellos(agent)
        assert len(hellos) == 1
        assert hellos[0]["bootId"] == agent.boot_id
        assert hellos[0]["capabilities"]["contractMinor"] == contract.MQTT_CONTRACT_MINOR

    def test_answers_only_with_a_hello_and_leaves_the_lines_alone(self):
        agent, _ = make_agent(lines=(16,), failsafe={16: 1})
        agent.on_heartbeat(_heartbeat())
        agent.gpio.write(16, 0)
        agent.on_hello_request(HELLO_REQUEST, is_retained=False)

        assert agent.client.topics() == [contract.build_hello_topic("bench")]
        assert agent.gpio.level(16) == 0

    def test_ignores_a_retained_request_replayed_on_connect(self):
        agent, _ = make_agent()
        agent.on_hello_request(HELLO_REQUEST, is_retained=True)
        assert agent.client.published == []

    def test_ignores_an_empty_payload_that_clears_a_retained_request(self):
        agent, _ = make_agent()
        agent.on_hello_request(b"", is_retained=False)
        assert agent.client.published == []


class TestBackendWiring:
    def test_no_lines_builds_a_backend_that_cannot_open_a_chip(self):
        config = AgentConfig(node_id="bench", sensor=SensorConfig(kind="simulated"))
        _, gpio = build_backends(config, is_simulated=False)
        assert isinstance(gpio, gpio_backends.NoGpio)

    # The production path must reach the real chardev backend, not a simulator that lies.
    def test_configured_lines_reach_the_real_backend(self, monkeypatch):
        config = AgentConfig(
            node_id="bench",
            sensor=SensorConfig(kind="simulated"),
            gpio=GpioConfig(lines=(5,), failsafe={5: 1}),
        )
        claimed: list[tuple] = []
        monkeypatch.setattr(
            gpio_backends.LgpioBackend,
            "claim",
            lambda _self, lines, failsafe: claimed.append((lines, failsafe)),
        )
        _, gpio = build_backends(config, is_simulated=False)
        assert isinstance(gpio, gpio_backends.LgpioBackend)
        assert claimed == [((5,), {5: 1})]

    # Whoever builds the backends, a virtual environment never reaches the chip.
    def test_a_virtual_environment_never_builds_real_backends(self):
        config = AgentConfig(
            node_id="bench",
            environment="staging",
            sensor=SensorConfig(kind="simulated"),
            gpio=GpioConfig(lines=(5,), failsafe={5: 1}),
        )
        with pytest.raises(ConfigError, match="would drive real relays"):
            build_backends(config, is_simulated=False)


def _command(**overrides) -> bytes:
    now = datetime.now(UTC)
    body = {
        "schema": contract.SCHEMAS["gpioSet"],
        "node": "bench",
        "ts": now.isoformat(),
        "id": "cmd-1",
        "issuedBy": "ctl",
        "expiresAt": (now + timedelta(seconds=15)).isoformat().replace("+00:00", "Z"),
        "lines": [{"pin": 16, "level": 0}],
    }
    body.update(overrides)
    return json.dumps(body).encode()


def _heartbeat(controller: str = "ctl") -> bytes:
    return json.dumps(
        {"schema": "heartbeat/1", "node": "bench", "ts": "", "controller": controller, "epoch": 1}
    ).encode()


# Found on real hardware: after failing safe, the retained gpio/state still said the relay was on.
class TestFailsafePublishesState:
    def _agent(self):
        config = AgentConfig(
            node_id="bench",
            sensor=SensorConfig(kind="simulated"),
            gpio=GpioConfig(lines=(5, 6), failsafe={5: 1, 6: 1}),
            deadman_s=30.0,
        )
        gpio = gpio_backends.SimulatedGpio()
        gpio.claim(config.gpio.lines, config.gpio.failsafe)
        client = _RecordingClient()
        agent = Agent(config, client=client, sensor=None, gpio=gpio, clock=FakeClock(start_s=0.0))
        return agent, gpio, client

    def test_the_deadman_republishes_every_line(self):
        agent, gpio, client = self._agent()
        agent.on_heartbeat(json.dumps({"controller": "ctl", "epoch": 1}).encode())
        gpio.write(5, 0)  # burner energised
        agent._clock.advance(31)
        assert agent.check_deadman() is True

        states = client.states()
        assert {state["pin"] for state in states} == {5, 6}
        # The bus is told level 1, matching the pad, not level 0.
        assert next(state for state in states if state["pin"] == 5)["level"] == 1
        assert all(state["known"] for state in states)

    # Hardware, then state, then alarm: anything reacting to the alarm can already read the truth.
    def test_state_is_published_before_the_alarm(self):
        agent, _gpio, client = self._agent()
        agent.enter_failsafe(contract.AlarmCode.SAFE_STATE_ENTERED, "x")
        schemas = [
            contract.read_schema_major(json.loads(payload)["schema"])
            and json.loads(payload)["schema"]
            for _topic, payload in client.published
        ]
        assert schemas.index("gpioState/1") < schemas.index("alarm/1")

    def test_an_unreadable_pad_is_published_as_unknown(self):
        agent, gpio, client = self._agent()
        gpio.level = lambda _pin: None
        agent.enter_failsafe(contract.AlarmCode.SAFE_STATE_ENTERED, "x")
        states = client.states()
        # Asserted first: `all()` over an empty list is True.
        assert {state["pin"] for state in states} == {5, 6}
        assert all(state["level"] is None and state["known"] is False for state in states)


class TestAnnouncingClearsRemovedLines:
    def _agent(self, removed_lines):
        config = AgentConfig(
            node_id="bench",
            gpio=GpioConfig(lines=(26,), failsafe={26: 0}),
            removed_lines=removed_lines,
        )
        gpio = gpio_backends.SimulatedGpio()
        gpio.claim(config.gpio.lines, config.gpio.failsafe)
        return Agent(config, FakeClient(), NoSensors(), gpio, clock=FakeClock())

    def test_connecting_clears_a_removed_line_after_reporting_the_claimed_ones(self):
        agent = self._agent(removed_lines=(21,))
        announce(agent)
        state_messages = [
            (topic, payload, qos, retain)
            for topic, payload, qos, retain in agent.client.published
            if "/gpio/state/" in topic
        ]
        assert [(topic, payload is None) for topic, payload, _, _ in state_messages] == [
            (contract.build_gpio_state_topic("bench", 26), False),
            (contract.build_gpio_state_topic("bench", 21), True),
        ]
        assert state_messages[-1][2:] == (1, True)

    def test_reconnecting_does_not_clear_a_removed_line_again(self):
        agent = self._agent(removed_lines=(21,))
        announce(agent)
        announce(agent)
        clears = [payload for topic, payload, _, _ in agent.client.published if payload is None]
        assert clears == [None]

    def test_a_removed_line_it_claims_again_is_never_cleared(self):
        agent = self._agent(removed_lines=(26,))
        announce(agent)
        assert None not in agent.client.payloads()


class _RecordingClient:
    def __init__(self):
        self.published: list[tuple[str, str]] = []

    def publish(self, topic, payload, qos=0, retain=False):
        self.published.append((topic, payload))

    def states(self) -> list[dict]:
        return [
            json.loads(payload)
            for _topic, payload in self.published
            if json.loads(payload)["schema"] == contract.SCHEMAS["gpioState"]
        ]
