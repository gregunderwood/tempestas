"""The leader's settings for a node: what the agent accepts, refuses, saves and boots from."""

from __future__ import annotations

import argparse
import json
import os
import stat
from datetime import UTC, datetime, timedelta

import pytest

from tempestas_agent import contract
from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import build_subscriptions, choose_config_source
from tempestas_agent.agent import Agent, build_backends
from tempestas_agent.board import BoardPaths, read_one_wire_pin, read_reserved_pins
from tempestas_agent.config import AgentConfig, load
from tempestas_agent.node_config import (
    ANSWER_RESULT,
    judge_node_config,
    save_settings,
)
from tempestas_agent.sensor import NoSensors
from tempestas_agent.update_command import ANSWER_ALARM, ANSWER_LOG
from test_agent import FakeClient

LEADER = "tempestas-leader"
NOW = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)
BARE_CONFIG = AgentConfig(node_id="bench")
I2C_RESERVED = {2: "it carries the I2C bus, which is on", 3: "it carries the I2C bus, which is on"}
NODE_ENVIRONMENT = {"TEMPESTAS_NODE_ID": "bench", "MQTT_URL": "mqtt://127.0.0.1:1883"}


def build_config_body(**overrides) -> dict:
    body = {
        "schema": contract.SCHEMAS["nodeConfig"],
        "node": "bench",
        "ts": NOW.isoformat(),
        "id": "config-1",
        "issuedBy": LEADER,
        "expiresAt": (NOW + timedelta(minutes=1)).isoformat(),
        "revision": 1,
        "sensor": {"kind": "scd4x", "sampleIntervalS": 10, "temperatureOffsetC": 3.2},
        "lines": [{"pin": 16, "failsafe": 1}, {"pin": 20, "failsafe": 0}],
    }
    return {**body, **overrides}


def judge(body: dict | bytes, **context):
    payload = body if isinstance(body, bytes) else json.dumps(body).encode()
    arguments = {
        "is_retained": False,
        "bound_controller": LEADER,
        "is_configured_by_hand": False,
        "current_config": BARE_CONFIG,
        "is_simulated": False,
        "reserved_pins": {},
        "now": NOW,
        **context,
    }
    return judge_node_config(payload, **arguments)


class TestJudging:
    def test_accepts_settings_from_the_bound_leader(self):
        verdict = judge(build_config_body())
        assert verdict.is_accepted
        assert verdict.document["gpio"] == {"lines": [16, 20], "failsafe": {"16": 1, "20": 0}}
        assert verdict.document["sensor"]["temperature_offset_c"] == 3.2

    def test_a_retained_config_is_dropped_with_an_alarm(self):
        verdict = judge(build_config_body(), is_retained=True)
        assert verdict.answer == ANSWER_ALARM
        assert verdict.alarm == contract.AlarmCode.RETAINED_COMMAND_DROPPED

    def test_waits_for_a_controller_before_taking_settings(self):
        verdict = judge(build_config_body(), bound_controller=None)
        assert not verdict.is_accepted
        assert verdict.answer == ANSWER_LOG

    def test_settings_from_any_login_but_the_leader_raise_a_conflict(self):
        verdict = judge(build_config_body(issuedBy="laptop"))
        assert verdict.alarm == contract.AlarmCode.CONTROLLER_CONFLICT

    def test_expired_settings_are_refused(self):
        verdict = judge(build_config_body(expiresAt=(NOW - timedelta(seconds=1)).isoformat()))
        assert verdict.alarm == contract.AlarmCode.COMMAND_EXPIRED

    @pytest.mark.parametrize("revision", [0, -1, "1", True, None])
    def test_a_revision_must_be_a_positive_whole_number(self, revision):
        assert judge(build_config_body(revision=revision)).answer == ANSWER_LOG

    def test_agent_toml_wins_over_the_leader(self):
        verdict = judge(build_config_body(), is_configured_by_hand=True)
        assert verdict.answer == ANSWER_RESULT
        assert "agent.toml" in verdict.reason

    # A heater or a fan failing on or off is the person's choice, never a default.
    @pytest.mark.parametrize(
        "line", [{"pin": 16}, {"pin": 16, "failsafe": True}, {"pin": 16, "failsafe": 2}]
    )
    def test_a_line_needs_a_chosen_failsafe_level(self, line):
        verdict = judge(build_config_body(lines=[line]))
        assert verdict.answer == ANSWER_RESULT
        assert "failsafe" in verdict.reason

    @pytest.mark.parametrize("pin", [0, 1, 28, 40])
    def test_refuses_pins_off_the_header(self, pin):
        verdict = judge(build_config_body(lines=[{"pin": pin, "failsafe": 0}]))
        assert verdict.refused_pins == [
            {"pin": pin, "reason": f"BCM {pin} is not a GPIO on the 40-pin header (BCM 2 to 27)"}
        ]

    def test_refuses_the_bus_pins_while_the_bus_is_on(self):
        verdict = judge(
            build_config_body(lines=[{"pin": 2, "failsafe": 0}, {"pin": 16, "failsafe": 0}]),
            reserved_pins=I2C_RESERVED,
        )
        assert [refused["pin"] for refused in verdict.refused_pins] == [2]
        assert "I2C" in verdict.refused_pins[0]["reason"]

    def test_refuses_a_pin_named_twice(self):
        lines = [{"pin": 16, "failsafe": 0}, {"pin": 16, "failsafe": 1}]
        verdict = judge(build_config_body(lines=lines))
        assert verdict.refused_pins == [
            {"pin": 16, "reason": "BCM 16 is named by more than one line"}
        ]

    def test_refuses_a_sensor_kind_the_leader_may_not_set(self):
        verdict = judge(build_config_body(sensor={"kind": "world"}))
        assert verdict.answer == ANSWER_RESULT
        assert "world" in verdict.reason

    def test_refuses_fields_it_does_not_know(self):
        lines = [{"pin": 16, "failsafe": 0, "activeLow": True}]
        assert "activeLow" in judge(build_config_body(lines=lines)).reason

    def test_refuses_a_number_that_is_not_one(self):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", "sampleIntervalS": "fast"}))
        assert "sampleIntervalS" in verdict.reason

    def test_refuses_settings_that_would_stop_the_agent_starting(self):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", "sampleIntervalS": 1}))
        assert verdict.answer == ANSWER_RESULT
        assert "sample_interval_s" in verdict.reason

    def test_a_virtual_node_refuses_real_hardware_unless_simulated(self):
        virtual_config = AgentConfig(node_id="bench", environment="staging")
        body = build_config_body(lines=[])
        assert not judge(body, current_config=virtual_config).is_accepted
        assert judge(body, current_config=virtual_config, is_simulated=True).is_accepted


class TestBoard:
    def test_reserves_nothing_while_the_buses_are_off(self, tmp_path):
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), ())
        assert read_reserved_pins(paths) == {}

    def test_reserves_the_i2c_and_one_wire_pins_while_they_are_on(self, tmp_path):
        (tmp_path / "i2c-1").touch()
        (tmp_path / "w1").mkdir()
        boot_config = tmp_path / "config.txt"
        boot_config.write_text("dtparam=i2c_arm=on\ndtoverlay=w1-gpio,gpiopin=17\n")
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), (str(boot_config),))
        assert sorted(read_reserved_pins(paths)) == [2, 3, 17]

    def test_the_one_wire_pin_defaults_to_bcm_4(self, tmp_path):
        boot_config = tmp_path / "config.txt"
        boot_config.write_text("dtoverlay=w1-gpio\n")
        assert read_one_wire_pin((str(boot_config),)) == 4
        assert read_one_wire_pin((str(tmp_path / "missing.txt"),)) == 4


class TestSaving:
    def test_saved_settings_load_as_the_lines_and_sensor_sent(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        save_settings(saved_file, judge(build_config_body(revision=7)).document)
        config = load(saved_file, environment=NODE_ENVIRONMENT)
        assert config.gpio.lines == (16, 20)
        assert config.gpio.failsafe == {16: 1, 20: 0}
        assert config.sensor.kind == "scd4x"
        assert config.config_revision == 7

    def test_saved_settings_are_not_world_readable(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        save_settings(saved_file, {"config_revision": 1})
        assert stat.S_IMODE(os.stat(saved_file).st_mode) == 0o640
        assert [path.name for path in tmp_path.iterdir()] == ["node-config.json"]


def make_agent(tmp_path, config: AgentConfig = BARE_CONFIG, has_saved_settings_path=True):
    saved_settings_path = str(tmp_path / "node-config.json") if has_saved_settings_path else None
    agent = Agent(
        config,
        FakeClient(),
        NoSensors(),
        gpio_backends.NoGpio(),
        saved_settings_path=saved_settings_path,
        read_reserved_pins=lambda: I2C_RESERVED,
    )
    agent.bound_controller = LEADER
    return agent


def results_published(agent) -> list[dict]:
    result_topic = contract.build_node_config_result_topic("bench")
    return [payload for topic, payload, _, _ in agent.client.published if topic == result_topic]


def deliver(agent, body: dict) -> None:
    body = {**body, "expiresAt": (datetime.now(UTC) + timedelta(minutes=1)).isoformat()}
    agent.on_node_config(json.dumps(body).encode(), is_retained=False)


class TestAgent:
    def test_saves_accepted_settings_answers_and_restarts_to_apply_them(self, tmp_path):
        agent = make_agent(tmp_path)
        deliver(agent, build_config_body())
        assert (tmp_path / "node-config.json").exists()
        assert results_published(agent) == [
            {**results_published(agent)[0], "id": "config-1", "revision": 1, "accepted": True}
        ]
        assert agent.restart_requested.is_set()

    def test_a_refusal_names_each_refused_pin_and_changes_nothing(self, tmp_path):
        agent = make_agent(tmp_path)
        deliver(agent, build_config_body(lines=[{"pin": 3, "failsafe": 0}]))
        (result,) = results_published(agent)
        assert result["accepted"] is False
        assert result["refusedPins"][0]["pin"] == 3
        assert not (tmp_path / "node-config.json").exists()
        assert not agent.restart_requested.is_set()

    def test_the_revision_it_runs_is_confirmed_without_a_restart(self, tmp_path):
        agent = make_agent(tmp_path, AgentConfig(node_id="bench", config_revision=1))
        deliver(agent, build_config_body())
        assert results_published(agent)[0]["accepted"] is True
        assert not agent.restart_requested.is_set()

    def test_a_node_run_from_agent_toml_refuses_the_leader(self, tmp_path):
        agent = make_agent(tmp_path, has_saved_settings_path=False)
        deliver(agent, build_config_body())
        assert results_published(agent)[0]["accepted"] is False
        assert not agent.restart_requested.is_set()

    def test_a_failed_save_is_a_refusal(self, tmp_path):
        agent = make_agent(tmp_path)
        agent.saved_settings_path = str(tmp_path / "missing-directory" / "node-config.json")
        deliver(agent, build_config_body())
        (result,) = results_published(agent)
        assert result["accepted"] is False
        assert "could not save" in result["reason"]
        assert not agent.restart_requested.is_set()

    def test_hello_reports_the_revision_it_runs(self, tmp_path):
        agent = make_agent(tmp_path, AgentConfig(node_id="bench", config_revision=4))
        assert agent.build_hello_payload()["configRevision"] == 4

    def test_subscribes_to_its_own_config_topic(self):
        assert (contract.build_node_config_topic("bench"), 1) in build_subscriptions("bench")


def build_arguments(tmp_path, **overrides) -> argparse.Namespace:
    arguments = {
        "config": None,
        "config_if_present": str(tmp_path / "agent.toml"),
        "saved_config": str(tmp_path / "node-config.json"),
        **overrides,
    }
    return argparse.Namespace(**arguments)


class TestStartingFrom:
    def test_agent_toml_wins_and_turns_the_leader_away(self, tmp_path):
        (tmp_path / "agent.toml").write_text('node_id = "bench"\n')
        (tmp_path / "node-config.json").write_text("{}")
        source = choose_config_source(build_arguments(tmp_path))
        assert source.path_to_load == str(tmp_path / "agent.toml")
        assert source.saved_settings_path is None

    def test_the_saved_settings_are_next(self, tmp_path):
        (tmp_path / "node-config.json").write_text("{}")
        source = choose_config_source(build_arguments(tmp_path))
        assert source.path_to_load == str(tmp_path / "node-config.json")
        assert source.saved_settings_path == str(tmp_path / "node-config.json")

    def test_with_neither_it_starts_bare_and_waits_for_the_leader(self, tmp_path):
        source = choose_config_source(build_arguments(tmp_path))
        assert source.path_to_load is None
        assert source.saved_settings_path == str(tmp_path / "node-config.json")

    def test_a_hand_deployed_unit_never_takes_the_leader_settings(self, tmp_path):
        (tmp_path / "node-config.json").write_text("{}")
        hand_written_file = str(tmp_path / "hand.toml")
        source = choose_config_source(build_arguments(tmp_path, config=hand_written_file))
        assert source == type(source)(hand_written_file, None)

    # With the server down, the saved lines are claimed at their failsafe levels at once.
    def test_boots_from_the_saved_settings_with_its_lines_at_their_failsafe_levels(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        save_settings(saved_file, judge(build_config_body(sensor={"kind": "none"})).document)
        config = load(saved_file, environment=NODE_ENVIRONMENT)
        _, gpio = build_backends(config, is_simulated=True)
        assert gpio.failsafe_levels == {16: 1, 20: 0}
