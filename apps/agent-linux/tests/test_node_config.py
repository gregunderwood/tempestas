"""The leader's settings for a node: what the agent accepts, refuses, saves and boots from."""

from __future__ import annotations

import argparse
import json
import math
import os
import stat
from datetime import UTC, datetime, timedelta
from functools import partial

import pytest

from tempestas_agent import agent as agent_module
from tempestas_agent import contract
from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import (
    ConfigSource,
    build_subscriptions,
    choose_config_source,
    load_or_start_bare,
    start_backends,
)
from tempestas_agent.agent import Agent, build_backends
from tempestas_agent.board import (
    BoardPaths,
    BusSettings,
    read_one_wire_pin,
    read_reserved_pins,
)
from tempestas_agent.board_report import Board, BoardPlaces
from tempestas_agent.board_requests import BoardFolder
from tempestas_agent.config import AgentConfig, ConfigError, load
from tempestas_agent.node_config import (
    ANSWER_RESULT,
    judge_node_config,
    save_settings,
)
from tempestas_agent.sensor import NoSensors
from tempestas_agent.update_command import ANSWER_ALARM, ANSWER_LOG
from test_agent import PUBLISH_NO_CONNECTION, PUBLISH_QUEUED, FakeClient, FakeClock

LEADER = "tempestas-leader"
PI_4_HEADER_CHIP = "pinctrl-bcm2711"
PI_5_HEADER_CHIP = "pinctrl-rp1"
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


def judge(body: dict | bytes, reserved_pins: dict[int, str] | None = None, **context):
    payload = body if isinstance(body, bytes) else json.dumps(body).encode()
    arguments = {
        "is_retained": False,
        "bound_controller": LEADER,
        "takes_settings_from_leader": True,
        "current_config": BARE_CONFIG,
        "is_simulated": False,
        "read_reserved_pins": lambda sensor_kind, chosen_buses: reserved_pins or {},
        "header_chip_label": PI_4_HEADER_CHIP,
        "now": NOW,
        **context,
    }
    return judge_node_config(payload, **arguments)


def judge_on_a_board_with_its_buses_off(body: dict, tmp_path):
    paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), ())
    return judge(body, read_reserved_pins=partial(read_reserved_pins, paths=paths))


class TestJudging:
    def test_accepts_settings_from_the_bound_leader(self):
        verdict = judge(build_config_body())
        assert verdict.is_accepted
        assert verdict.document["gpio"] == {
            "lines": [16, 20],
            "failsafe": {"16": 1, "20": 0},
            "chip_label": PI_4_HEADER_CHIP,
        }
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
        verdict = judge(build_config_body(), takes_settings_from_leader=False)
        assert verdict.answer == ANSWER_RESULT
        assert "agent.toml" in verdict.reason

    # A heater or a fan failing on or off is the person's choice, never a default.
    @pytest.mark.parametrize(
        "line",
        [
            {"pin": 16},
            {"pin": 16, "failsafe": True},
            {"pin": 16, "failsafe": 2},
            {"pin": 16, "failsafe": 1.0},
        ],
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

    @pytest.mark.parametrize("field", ["sampleIntervalS", "altitudeM", "temperatureOffsetC"])
    def test_answers_a_number_too_large_to_hold(self, field):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", field: 10**400}))
        assert verdict.answer == ANSWER_RESULT
        assert not verdict.is_accepted

    def test_refuses_a_number_that_is_not_one(self):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", "sampleIntervalS": "fast"}))
        assert "sampleIntervalS" in verdict.reason

    # The interval is the main loop's tick, where the dead-man is checked.
    @pytest.mark.parametrize("interval", [1, 16, 3600, math.inf, math.nan])
    def test_refuses_an_interval_that_starves_the_dead_man_or_repeats(self, interval):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", "sampleIntervalS": interval}))
        assert verdict.answer == ANSWER_RESULT
        assert "sample_interval_s" in verdict.reason

    @pytest.mark.parametrize(
        "sensor",
        [
            {"kind": "scd4x", "temperatureOffsetC": -math.inf},
            {"kind": "scd4x", "temperatureOffsetC": 25},
            {"kind": "scd4x", "altitudeM": 1_000_000_000},
        ],
    )
    def test_refuses_an_offset_or_altitude_out_of_reason(self, sensor):
        assert judge(build_config_body(sensor=sensor)).answer == ANSWER_RESULT

    # A sensor id is a topic segment: "+" would stop the first sample publish.
    @pytest.mark.parametrize("sensor_id", ["+", "", "a/b", 42])
    def test_refuses_a_sensor_id_that_cannot_be_a_topic(self, sensor_id):
        verdict = judge(build_config_body(sensor={"kind": "scd4x", "sensorId": sensor_id}))
        assert verdict.answer == ANSWER_RESULT

    def test_a_virtual_node_refuses_real_hardware_unless_simulated(self):
        virtual_config = AgentConfig(node_id="bench", environment="staging")
        body = build_config_body(lines=[])
        assert not judge(body, current_config=virtual_config).is_accepted
        assert judge(body, current_config=virtual_config, is_simulated=True).is_accepted

    def test_a_production_node_refuses_a_simulated_sensor(self):
        body = build_config_body(sensor={"kind": "simulated"}, lines=[])
        assert "production" in judge(body).reason
        assert judge(body, is_simulated=True).is_accepted

    # The bus would be turned on from this same configuration, under the relay.
    def test_refuses_the_pins_of_the_bus_its_sensor_needs_while_that_bus_is_off(self, tmp_path):
        on_one_wire = build_config_body(
            sensor={"kind": "ds18b20", "probes": [{"rom": "28-0123456789ab", "sensorId": "air"}]},
            lines=[{"pin": 4, "failsafe": 0}],
        )
        on_i2c = build_config_body(lines=[{"pin": 3, "failsafe": 0}])
        for body in (on_one_wire, on_i2c):
            verdict = judge_on_a_board_with_its_buses_off(body, tmp_path)
            assert verdict.refused_pins, body["sensor"]["kind"]

    # Lines go to the chip behind this board's header, never an assumed Pi 4's.
    def test_names_the_chip_behind_this_boards_header(self):
        verdict = judge(build_config_body(), header_chip_label=PI_5_HEADER_CHIP)
        assert verdict.document["gpio"]["chip_label"] == PI_5_HEADER_CHIP
        assert verdict.gpio.chip_label == PI_5_HEADER_CHIP

    def test_refuses_lines_on_a_board_whose_header_chip_it_does_not_know(self):
        verdict = judge(build_config_body(), header_chip_label=None)
        assert "header GPIO chip" in verdict.reason
        assert judge(build_config_body(lines=[]), header_chip_label=None).is_accepted

    def test_with_no_sensor_and_the_buses_off_their_pins_are_free(self, tmp_path):
        body = build_config_body(sensor={"kind": "none"}, lines=[{"pin": 4, "failsafe": 0}])
        assert judge_on_a_board_with_its_buses_off(body, tmp_path).is_accepted


class TestBoard:
    def test_reserves_nothing_while_the_buses_are_off(self, tmp_path):
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), ())
        assert read_reserved_pins("none", paths=paths) == {}

    def test_reserves_the_i2c_and_one_wire_pins_while_they_are_on(self, tmp_path):
        (tmp_path / "i2c-1").touch()
        (tmp_path / "w1" / "w1_bus_master2").mkdir(parents=True)
        boot_config = tmp_path / "config.txt"
        boot_config.write_text("dtparam=i2c_arm=on\ndtoverlay=w1-gpio,gpiopin=17\n")
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), (str(boot_config),))
        assert sorted(read_reserved_pins("none", paths=paths)) == [2, 3, 17]

    def test_reserves_the_bus_a_sensor_needs_before_it_is_on(self, tmp_path):
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), ())
        assert sorted(read_reserved_pins("scd4x", paths=paths)) == [2, 3]
        assert sorted(read_reserved_pins("ds18b20", paths=paths)) == [4]

    @pytest.mark.parametrize(
        ("chips", "header_chip"),
        [
            ({"pinctrl-rp1": 4, "gpio-brcmstb@107d508500": 0}, "pinctrl-rp1"),
            ({"pinctrl-bcm2835": 0}, "pinctrl-bcm2835"),
            ({"some-expander": 2}, None),
        ],
    )
    def test_finds_the_chip_behind_the_header(self, monkeypatch, chips, header_chip):
        monkeypatch.setattr(gpio_backends, "read_chip_numbers_by_label", lambda: chips)
        assert gpio_backends.find_header_chip_label() == header_chip

    def test_the_one_wire_pin_defaults_to_bcm_4(self, tmp_path):
        boot_config = tmp_path / "config.txt"
        boot_config.write_text("dtoverlay=w1-gpio\n")
        assert read_one_wire_pin((str(boot_config),)) == 4
        assert read_one_wire_pin((str(tmp_path / "missing.txt"),)) == 4

    def test_reads_a_one_wire_pin_set_on_its_own_line(self, tmp_path):
        boot_config = tmp_path / "config.txt"
        boot_config.write_text(
            "dtoverlay=w1-gpio\ndtparam=gpiopin=17\ndtoverlay=gpio-fan\ndtparam=gpiopin=18\n"
        )
        assert read_one_wire_pin((str(boot_config),)) == 17

    def test_a_pin_set_for_a_later_overlay_is_not_the_one_wire_pin(self, tmp_path):
        boot_config = tmp_path / "config.txt"
        boot_config.write_text("dtoverlay=w1-gpio\ndtoverlay=gpio-fan\ndtparam=gpiopin=18\n")
        assert read_one_wire_pin((str(boot_config),)) == 4


class TestSaving:
    def test_saved_settings_load_as_the_lines_and_sensor_sent(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        save_settings(saved_file, judge(build_config_body(revision=7)).document)
        config = load(saved_file, environment=NODE_ENVIRONMENT)
        assert config.gpio.lines == (16, 20)
        assert config.gpio.failsafe == {16: 1, 20: 0}
        assert config.sensor.kind == "scd4x"
        assert config.config_revision == 7
        assert config.config_id == "config-1"

    def test_saved_settings_are_not_world_readable(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        save_settings(saved_file, {"config_revision": 1})
        assert stat.S_IMODE(os.stat(saved_file).st_mode) == 0o640
        assert [path.name for path in tmp_path.iterdir()] == ["node-config.json"]


def make_agent(
    tmp_path,
    config: AgentConfig = BARE_CONFIG,
    has_saved_settings_path=True,
    clock=None,
    has_started_from_saved_settings: bool | None = None,
):
    saved_settings_path = str(tmp_path / "node-config.json") if has_saved_settings_path else None
    if has_started_from_saved_settings is None:
        has_started_from_saved_settings = config.config_revision is not None
    agent = Agent(
        config,
        FakeClient(),
        NoSensors(),
        gpio_backends.NoGpio(),
        clock=clock or FakeClock(),
        saved_settings_path=saved_settings_path,
        has_started_from_saved_settings=has_started_from_saved_settings,
        read_reserved_pins=lambda sensor_kind, chosen_buses: I2C_RESERVED,
        find_header_chip_label=lambda: PI_4_HEADER_CHIP,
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

    def test_settings_it_already_runs_are_confirmed_without_a_restart(self, tmp_path):
        agent = make_agent(tmp_path, AgentConfig(node_id="bench", config_revision=1))
        deliver(agent, build_config_body(revision=2, sensor={"kind": "none"}, lines=[]))
        assert results_published(agent)[0]["accepted"] is True
        assert not agent.restart_requested.is_set()
        hellos = [topic for topic in agent.client.topics() if topic.endswith("/hello")]
        assert hellos, "the leader learns the recorded revision without waiting for a reconnect"
        assert agent.build_hello_payload()["configRevision"] == 2
        assert agent.build_hello_payload()["configId"] == "config-1"
        assert json.loads((tmp_path / "node-config.json").read_text())["config_revision"] == 2

    # A rebuilt leader counts from 1 again; what decides is what the node runs.
    def test_new_settings_under_the_revision_it_runs_are_still_applied(self, tmp_path):
        clock = FakeClock()
        agent = make_agent(tmp_path, AgentConfig(node_id="bench", config_revision=1), clock=clock)
        clock.advance(75)
        deliver(agent, build_config_body(revision=1))
        assert results_published(agent)[0]["accepted"] is True
        assert agent.restart_requested.is_set()

    # systemd gives up after five starts in 300 s, and every applied change is a start.
    def test_waits_between_changes_that_each_cost_a_restart(self, tmp_path):
        clock = FakeClock()
        running_saved_settings = AgentConfig(node_id="bench", config_revision=1)
        agent = make_agent(tmp_path, running_saved_settings, clock=clock)
        deliver(agent, build_config_body(revision=2))
        (result,) = results_published(agent)
        assert result["accepted"] is False
        assert "once it has run 75 s" in result["reason"]
        clock.advance(75)
        deliver(agent, build_config_body(revision=2))
        assert results_published(agent)[-1]["accepted"] is True

    def test_a_bare_agent_takes_its_first_settings_at_once(self, tmp_path):
        agent = make_agent(tmp_path)
        deliver(agent, build_config_body())
        assert results_published(agent)[0]["accepted"] is True

    def test_empty_settings_on_a_pi_5_need_no_restart_from_bare(self, tmp_path):
        agent = make_agent(tmp_path)
        agent._find_header_chip_label = lambda: PI_5_HEADER_CHIP
        deliver(agent, build_config_body(sensor={"kind": "none"}, lines=[]))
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

    # Revisions are numbered by each leader's own database; the id says whose settings these are.
    def test_hello_reports_the_revision_and_command_it_runs(self, tmp_path):
        running = AgentConfig(node_id="bench", config_revision=4, config_id="config-4")
        hello = make_agent(tmp_path, running).build_hello_payload()
        assert (hello["configRevision"], hello["configId"]) == (4, "config-4")

    def test_saved_settings_with_an_id_that_is_not_text_are_refused(self, tmp_path):
        saved_file = tmp_path / "node-config.json"
        document = judge(build_config_body()).document
        save_settings(saved_file, {**document, "config_id": 7})
        with pytest.raises(ConfigError):
            load(saved_file, environment=NODE_ENVIRONMENT)

    # The leader offers the node's pins only to a node that will take them.
    def test_hello_says_whether_it_takes_settings_from_the_leader(self, tmp_path):
        assert make_agent(tmp_path).build_hello_payload()["takesConfig"] is True
        from_agent_toml = make_agent(tmp_path, has_saved_settings_path=False)
        assert from_agent_toml.build_hello_payload()["takesConfig"] is False

    def test_subscribes_to_its_own_config_topic(self):
        assert (contract.build_node_config_topic("bench"), 1) in build_subscriptions("bench")


TWO_LINES = [{"pin": 16, "failsafe": 1}, {"pin": 20, "failsafe": 0}]
ONE_LINE = [{"pin": 16, "failsafe": 1}]


def start_from_saved_settings(tmp_path, lines, clock=None, **settings):
    """An agent as a restart into the saved settings of `lines` leaves it."""
    saved_file = tmp_path / "node-config.json"
    if not saved_file.exists():
        save_settings(saved_file, judge(build_config_body(lines=lines, **settings)).document)
    config = load(saved_file, environment=NODE_ENVIRONMENT)
    return make_agent(tmp_path, config, clock=clock)


def saved_removed_lines(tmp_path) -> list[int]:
    return json.loads((tmp_path / "node-config.json").read_text())["removed_lines"]


def clears_published(agent) -> list[str]:
    return [topic for topic, payload, _, _ in agent.client.published if payload is None]


def restart(tmp_path, agent):
    """The same agent once systemd has restarted it into what it saved."""
    config = load(tmp_path / "node-config.json", environment=NODE_ENVIRONMENT)
    restarted = make_agent(tmp_path, config)
    restarted.client = agent.client
    return restarted


class TestRemovedLines:
    def test_settings_that_drop_a_line_record_the_removed_line(self, tmp_path):
        clock = FakeClock()
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock)
        clock.advance(75)
        deliver(agent, build_config_body(revision=2, lines=ONE_LINE))
        assert agent.restart_requested.is_set()
        assert saved_removed_lines(tmp_path) == [20]
        assert clears_published(agent) == [], "it clears only once it runs without the line"

    def test_a_removed_line_is_cleared_once_after_the_restart(self, tmp_path):
        clock = FakeClock()
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock)
        clock.advance(75)
        deliver(agent, build_config_body(revision=2, lines=ONE_LINE))
        restarted = restart(tmp_path, agent)
        restarted.clear_removed_lines_state()
        restarted.clear_removed_lines_state()
        assert clears_published(restarted) == [contract.build_gpio_state_topic("bench", 20)]
        clear = next(message for message in restarted.client.published if message[1] is None)
        assert clear[2:] == contract.QOS["gpioState"]

    def test_a_kept_or_changed_line_is_not_a_removed_line(self, tmp_path):
        clock = FakeClock()
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock)
        clock.advance(75)
        changed_failsafe = [{"pin": 16, "failsafe": 0}, {"pin": 20, "failsafe": 0}]
        deliver(agent, build_config_body(revision=2, lines=changed_failsafe))
        assert saved_removed_lines(tmp_path) == []
        restarted = restart(tmp_path, agent)
        restarted.clear_removed_lines_state()
        assert clears_published(restarted) == []

    def test_a_first_boot_with_no_earlier_settings_clears_no_removed_line(self, tmp_path):
        agent = make_agent(tmp_path)
        deliver(agent, build_config_body(lines=ONE_LINE))
        assert saved_removed_lines(tmp_path) == []
        restarted = restart(tmp_path, agent)
        restarted.clear_removed_lines_state()
        assert clears_published(restarted) == []

    def test_a_hand_deployed_agent_toml_names_no_removed_line(self, tmp_path):
        hand_written_file = tmp_path / "agent.toml"
        hand_written_file.write_text('node_id = "bench"\nremoved_lines = [20]\n')
        config = load(hand_written_file, environment=NODE_ENVIRONMENT)
        assert config.removed_lines == ()
        agent = make_agent(tmp_path, config, has_saved_settings_path=False)
        agent.clear_removed_lines_state()
        assert clears_published(agent) == []

    def test_a_removed_line_whose_clear_never_left_is_cleared_on_the_next_connect(self, tmp_path):
        clock = FakeClock()
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock)
        clock.advance(75)
        deliver(agent, build_config_body(revision=2, lines=ONE_LINE))
        restarted = restart(tmp_path, agent)
        restarted.client.publish_rc = PUBLISH_NO_CONNECTION
        restarted.clear_removed_lines_state()
        restarted.client.publish_rc = PUBLISH_QUEUED
        restarted.clear_removed_lines_state()
        restarted.clear_removed_lines_state()
        state_topic = contract.build_gpio_state_topic("bench", 20)
        assert clears_published(restarted) == [state_topic, state_topic]

    def test_a_removed_line_not_yet_cleared_is_carried_into_the_next_settings(self, tmp_path):
        clock = FakeClock()
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock)
        clock.advance(75)
        deliver(agent, build_config_body(revision=2, lines=ONE_LINE))
        restarted = restart(tmp_path, agent)
        restarted._clock.advance(75)
        deliver(restarted, build_config_body(revision=3, lines=[]))
        assert saved_removed_lines(tmp_path) == [16, 20]

    def test_settings_it_already_runs_clear_a_removed_line_at_once(self, tmp_path):
        save_settings(
            tmp_path / "node-config.json", judge(build_config_body(lines=TWO_LINES)).document
        )
        # As a node that could not claim its saved lines runs: bare, and never restarted for this.
        agent = make_agent(tmp_path, AgentConfig(node_id="bench"))
        deliver(agent, build_config_body(revision=2, sensor={"kind": "none"}, lines=[]))
        assert not agent.restart_requested.is_set()
        assert clears_published(agent) == [
            contract.build_gpio_state_topic("bench", 16),
            contract.build_gpio_state_topic("bench", 20),
        ]
        assert saved_removed_lines(tmp_path) == [16, 20]

    @pytest.mark.parametrize("removed_lines", ["20", [20.0], [True], {"20": 1}])
    def test_saved_removed_lines_that_are_not_pins_are_refused(self, tmp_path, removed_lines):
        saved_file = tmp_path / "node-config.json"
        document = judge(build_config_body()).document
        save_settings(saved_file, {**document, "removed_lines": removed_lines})
        with pytest.raises(ConfigError):
            load(saved_file, environment=NODE_ENVIRONMENT)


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


class UnclaimableGpio(gpio_backends.SimulatedGpio):
    def claim(self, lines, failsafe):
        if lines:
            raise gpio_backends.GpioUnavailable("line 16 is busy")


class FailingSensor(NoSensors):
    def start(self) -> None:
        raise PermissionError("/dev/i2c-1")


def save_and_load(tmp_path, body: dict) -> tuple[AgentConfig, ConfigSource]:
    saved_file = tmp_path / "node-config.json"
    save_settings(saved_file, judge(body).document)
    source = ConfigSource(str(saved_file), str(saved_file))
    return load(saved_file, environment=NODE_ENVIRONMENT), source


class TestDeadman:
    def test_saves_and_boots_into_the_deadman_the_leader_chose(self, tmp_path):
        config, _ = save_and_load(tmp_path, build_config_body(deadManS=600))
        assert config.deadman_s == 600
        assert make_agent(tmp_path, config).build_hello_payload()["deadManS"] == 600

    def test_settings_without_a_deadman_leave_the_default(self, tmp_path):
        config, _ = save_and_load(tmp_path, build_config_body())
        assert config.deadman_s == 30

    @pytest.mark.parametrize("deadman_s", [30, 900])
    def test_takes_a_deadman_at_either_bound(self, deadman_s):
        assert judge(build_config_body(deadManS=deadman_s)).deadman_s == deadman_s

    @pytest.mark.parametrize(
        "deadman_s", [29, 901, 0, -600, 86_400, 60.5, 600.0, "600", True, None, math.inf, math.nan]
    )
    def test_refuses_a_bad_deadman_with_a_reason(self, deadman_s):
        verdict = judge(build_config_body(deadManS=deadman_s))
        assert verdict.answer == ANSWER_RESULT
        assert "dead-man" in verdict.reason
        assert "from 30 to 900" in verdict.reason

    @pytest.mark.parametrize(("running_s", "sent"), [(30, {"deadManS": 600}), (600, {})])
    def test_restarts_when_only_the_deadman_changes(self, tmp_path, running_s, sent):
        clock = FakeClock()
        already_sent = {} if running_s == 30 else {"deadManS": running_s}
        agent = start_from_saved_settings(tmp_path, TWO_LINES, clock=clock, **already_sent)
        assert agent.config.deadman_s == running_s
        clock.advance(75)

        deliver(agent, build_config_body(revision=2, lines=TWO_LINES, **sent))

        assert results_published(agent)[0]["accepted"] is True
        assert agent.restart_requested.is_set()
        assert restart(tmp_path, agent).config.deadman_s == sent.get("deadManS", 30)

    def test_the_deadman_it_already_runs_costs_no_restart(self, tmp_path):
        agent = start_from_saved_settings(tmp_path, TWO_LINES, deadManS=600)
        deliver(agent, build_config_body(revision=2, lines=TWO_LINES, deadManS=600))
        assert results_published(agent)[0]["accepted"] is True
        assert not agent.restart_requested.is_set()

    # An agent before contract 1.7 reads deadman_s from this file, and its page says it runs 30 s.
    def test_an_agent_rolled_back_finds_no_deadman_it_would_run(self):
        document = judge(build_config_body(deadManS=600)).document
        assert document["leader_deadman_s"] == 600
        assert "deadman_s" not in document

    @pytest.mark.parametrize("deadman_s", [5, 86_400, "600", None])
    def test_a_bad_saved_deadman_starts_it_bare(self, tmp_path, monkeypatch, deadman_s):
        monkeypatch.setenv("TEMPESTAS_NODE_ID", "bench")
        saved_file = tmp_path / "node-config.json"
        document = judge(build_config_body()).document
        save_settings(saved_file, {**document, "leader_deadman_s": deadman_s})
        config, problem = load_or_start_bare(ConfigSource(str(saved_file), str(saved_file)))
        assert (config.has_gpio, config.deadman_s) == (False, 30)
        assert "dead-man" in problem

    def test_a_bare_fallback_goes_back_to_the_default_deadman(self, tmp_path, monkeypatch):
        config, source = save_and_load(
            tmp_path, build_config_body(sensor={"kind": "none"}, deadManS=600)
        )
        monkeypatch.setattr(gpio_backends, "build", lambda *arguments: UnclaimableGpio())
        assert start_backends(config, source, is_simulated=True).config.deadman_s == 30

    def test_lines_kept_without_their_sensor_keep_their_deadman(self, tmp_path, monkeypatch):
        config, source = save_and_load(tmp_path, build_config_body(deadManS=600))
        monkeypatch.setattr(agent_module, "_build_sensor_set", lambda *arguments: FailingSensor())
        started = start_backends(config, source, is_simulated=True)
        assert started.config.has_gpio is True
        assert started.config.deadman_s == 600

    # No hand-deployed machine may stop starting after an upgrade.
    @pytest.mark.parametrize("deadman_s", [5.0, 45.5, 3600.0])
    def test_agent_toml_keeps_a_deadman_the_leader_could_not_send(self, tmp_path, deadman_s):
        hand_written = tmp_path / "agent.toml"
        hand_written.write_text(f'node_id = "bench"\ndeadman_s = {deadman_s}\n')
        assert load(hand_written, environment={}).deadman_s == deadman_s


class TestSettingsThatCannotRun:
    def test_saved_lines_it_cannot_claim_start_it_bare_and_reachable(self, tmp_path, monkeypatch):
        config, source = save_and_load(tmp_path, build_config_body(sensor={"kind": "none"}))
        monkeypatch.setattr(gpio_backends, "build", lambda *arguments: UnclaimableGpio())
        started = start_backends(config, source, is_simulated=True)
        assert started.config.has_gpio is False
        assert started.config.config_revision is None
        assert started.config.config_id is None
        assert started.sensor.sensors() == []
        assert "could not claim" in started.settings_problem

    def test_a_saved_sensor_that_will_not_start_keeps_the_lines_claimed(
        self, tmp_path, monkeypatch
    ):
        config, source = save_and_load(tmp_path, build_config_body())
        monkeypatch.setattr(agent_module, "_build_sensor_set", lambda *arguments: FailingSensor())
        started = start_backends(config, source, is_simulated=True)
        assert started.gpio.failsafe_levels == {16: 1, 20: 0}
        assert started.config.has_gpio is True
        assert started.sensor.sensors() == []
        assert "sensor" in started.settings_problem
        assert (started.config.config_revision, started.config.config_id) == (None, None)

    def test_saved_settings_it_cannot_read_start_it_bare(self, tmp_path, monkeypatch):
        monkeypatch.setenv("TEMPESTAS_NODE_ID", "bench")
        saved_file = tmp_path / "node-config.json"
        saved_file.write_text(json.dumps({"config_revision": 3, "sensor": {"kind": "sht4x"}}))
        config, problem = load_or_start_bare(ConfigSource(str(saved_file), str(saved_file)))
        assert config.has_gpio is False
        assert config.config_revision is None
        assert "could not read the saved settings" in problem

    def test_an_agent_toml_it_cannot_read_still_stops_it(self, tmp_path):
        hand_written = tmp_path / "agent.toml"
        hand_written.write_text('node_id = "bench"\n[sensor]\nkind = "sht4x"\n')
        with pytest.raises(ConfigError):
            load_or_start_bare(ConfigSource(str(hand_written), None))

    def test_a_recorded_revision_settles_the_start_up_problem(self, tmp_path):
        agent = make_agent(tmp_path, has_started_from_saved_settings=True)
        agent.settings_problem = "could not claim the saved settings' lines"
        deliver(agent, build_config_body(sensor={"kind": "none"}, lines=[]))
        assert agent.settings_problem is None
        agent.client.published.clear()
        agent.report_settings_problem()
        assert agent.client.published == []

    def test_agent_toml_settings_that_cannot_run_still_stop_it(self, tmp_path, monkeypatch):
        hand_written = tmp_path / "agent.toml"
        hand_written.write_text(
            'node_id = "bench"\n[gpio]\nlines = [16]\n[gpio.failsafe]\n16 = 1\n'
        )
        monkeypatch.setattr(gpio_backends, "build", lambda *arguments: UnclaimableGpio())
        config = load(hand_written, environment={})
        with pytest.raises(gpio_backends.GpioUnavailable):
            start_backends(config, ConfigSource(str(hand_written), None), True)

    # A fallback clears the revision, and the same failing settings must not restart it at will.
    def test_a_node_that_fell_back_still_waits_before_restarting(self, tmp_path):
        clock = FakeClock()
        fell_back = AgentConfig(node_id="bench", config_revision=None)
        agent = make_agent(tmp_path, fell_back, clock=clock, has_started_from_saved_settings=True)
        deliver(agent, build_config_body())
        assert results_published(agent)[0]["accepted"] is False
        assert not agent.restart_requested.is_set()
        clock.advance(75)
        deliver(agent, build_config_body())
        assert agent.restart_requested.is_set()

    # A leader that was away when the node connected hears it with the next hello it asks for.
    @pytest.mark.parametrize(
        "ask_for_hello",
        [
            lambda agent: agent.say_hello(),
            lambda agent: agent.on_server_status(b'{"state": "online"}', is_retained=False),
            lambda agent: agent.on_hello_request(b'{"from": "follower"}', is_retained=False),
        ],
        ids=["on connect", "when the leader returns", "when a server asks"],
    )
    def test_the_leader_hears_why_the_saved_settings_were_not_applied(
        self, tmp_path, ask_for_hello
    ):
        agent = make_agent(tmp_path)
        agent.settings_problem = "could not claim the saved settings' lines"
        ask_for_hello(agent)
        hello_and_alarm = [
            (topic.rsplit("/", 1)[-1], payload)
            for topic, payload, _, _ in agent.client.published
            if topic.endswith(("/hello", "/alarm"))
        ]
        assert [kind for kind, _ in hello_and_alarm] == ["hello", "alarm"]
        assert hello_and_alarm[1][1]["code"] == contract.AlarmCode.SETTINGS_NOT_APPLIED

    def test_a_revision_or_id_in_agent_toml_is_ignored(self, tmp_path):
        hand_written = tmp_path / "agent.toml"
        hand_written.write_text('node_id = "bench"\nconfig_revision = 9\nconfig_id = "config-9"\n')
        config = load(hand_written, environment={})
        assert (config.config_revision, config.config_id) == (None, None)

    @pytest.mark.parametrize("revision", [0, "3", True])
    def test_saved_settings_with_a_bad_revision_are_refused(self, tmp_path, revision):
        saved_file = tmp_path / "node-config.json"
        saved_file.write_text(json.dumps({"config_revision": revision}))
        with pytest.raises(ConfigError, match="config_revision"):
            load(saved_file, environment=NODE_ENVIRONMENT)

    def test_agent_toml_is_held_to_the_same_interval(self, tmp_path):
        hand_written = tmp_path / "agent.toml"
        hand_written.write_text(
            'node_id = "bench"\n[sensor]\nkind = "scd4x"\nsample_interval_s = 60\n'
        )
        with pytest.raises(ConfigError, match="dead-man"):
            load(hand_written, environment={})


BOARD_SETTINGS = {"isI2cOn": True, "oneWirePin": 17}


def judge_board_settings(settings, other_fields: dict | None = None, **context):
    body = build_config_body(
        boardSettings=settings, sensor={"kind": "none"}, **(other_fields or {})
    )
    paths = BoardPaths("/nonexistent/i2c-1", "/nonexistent/w1", ())
    return judge(
        body,
        **{
            "can_write_board_settings": True,
            "read_reserved_pins": partial(read_reserved_pins, paths=paths),
            **context,
        },
    )


class TestBoardSettings:
    def test_saves_them_under_a_key_of_their_own(self):
        verdict = judge_board_settings(BOARD_SETTINGS)
        assert verdict.is_accepted
        assert verdict.document["board_settings"] == {"is_i2c_on": True, "one_wire_pin": 17}

    @pytest.mark.parametrize(
        ("settings", "context", "reason"),
        [
            (BOARD_SETTINGS, {"can_write_board_settings": False}, "no helper"),
            ([], {}, "not an object"),
            ({**BOARD_SETTINGS, "spi": True}, {}, "unknown fields: spi"),
            ({"isI2cOn": 1, "oneWirePin": None}, {}, "true or false"),
            ({"isI2cOn": False, "oneWirePin": 40}, {}, "not a GPIO"),
            ({"isI2cOn": False, "oneWirePin": "17"}, {}, "not a GPIO"),
            ({"isI2cOn": True, "oneWirePin": 3}, {}, "both I2C and 1-wire"),
            ({"isI2cOn": False, "oneWirePin": 26}, {"header_pins": (4, 17)}, "not a GPIO"),
        ],
    )
    def test_refuses(self, settings, context, reason):
        verdict = judge_board_settings(settings, **context)
        assert not verdict.is_accepted
        assert verdict.answer == ANSWER_RESULT
        assert reason in verdict.reason

    @pytest.mark.parametrize("pin", [16, 20])
    def test_refuses_a_line_on_the_1_wire_pin_it_would_turn_on(self, pin):
        verdict = judge_board_settings({"isI2cOn": False, "oneWirePin": pin})
        assert [refused["pin"] for refused in verdict.refused_pins] == [pin]

    def test_the_chosen_1_wire_pin_frees_the_usual_one_for_a_line(self, tmp_path):
        chosen = BusSettings(one_wire_pin=17)
        paths = BoardPaths(str(tmp_path / "i2c-1"), str(tmp_path / "w1"), ())
        assert set(read_reserved_pins("ds18b20", chosen, paths)) == {17}

    def test_an_order_without_them_leaves_the_boot_file_alone(self, tmp_path):
        agent, requests = make_agent_with_a_helper(tmp_path)
        deliver(agent, build_config_body(sensor={"kind": "none"}))
        assert list(requests.iterdir()) == []

    def test_asks_the_helper_to_write_what_it_saved_and_nothing_more(self, tmp_path):
        agent, requests = make_agent_with_a_helper(tmp_path)
        deliver(agent, build_config_body(boardSettings=BOARD_SETTINGS, sensor={"kind": "none"}))
        assert (requests / "write").read_text() == "config-1\n"
        assert agent.restart_requested.is_set()

    # A node whose lines were claimed before this release gets its boot levels from one more send.
    def test_settings_it_already_runs_are_still_written(self, tmp_path):
        agent, requests = make_agent_with_a_helper(tmp_path)
        deliver(
            agent,
            build_config_body(boardSettings=BOARD_SETTINGS, sensor={"kind": "none"}, lines=[]),
        )
        assert not agent.restart_requested.is_set()
        assert (requests / "write").read_text() == "config-1\n"
        assert agent.config.bus_settings == BusSettings(True, 17)

    def test_another_hold_time_restarts_it_and_keeps_its_board_settings(self, tmp_path):
        clock = FakeClock()
        agent, requests = make_agent_with_a_helper(tmp_path, clock=clock)
        settings = {"boardSettings": BOARD_SETTINGS, "sensor": {"kind": "none"}, "lines": []}
        deliver(agent, build_config_body(**settings))
        clock.advance(75)
        deliver(agent, build_config_body(id="config-2", revision=2, deadManS=900, **settings))
        assert results_published(agent)[-1]["accepted"] is True
        assert agent.restart_requested.is_set()
        assert (requests / "write").read_text() == "config-2\n"
        saved = load(tmp_path / "node-config.json", environment=NODE_ENVIRONMENT)
        assert (saved.deadman_s, saved.bus_settings) == (900, BusSettings(True, 17))

    def test_a_refused_configuration_asks_for_nothing(self, tmp_path):
        agent, requests = make_agent_with_a_helper(tmp_path)
        deliver(agent, build_config_body(boardSettings=BOARD_SETTINGS, lines=[{"pin": 17}]))
        assert list(requests.iterdir()) == []


def make_agent_with_a_helper(tmp_path, **options):
    folder = BoardFolder(tmp_path / "board")
    folder.requests_folder.mkdir(parents=True)
    boot_file = tmp_path / "config.txt"
    boot_file.write_bytes(b"")
    agent = make_agent(tmp_path, **options)
    agent.board = Board(
        BoardPlaces(folder=folder, boot_file=boot_file),
        find_chip_label=lambda: PI_4_HEADER_CHIP,
        read_model=lambda: None,
    )
    return agent, folder.requests_folder


# The settings every earlier agent reads; it skips any other key at the top.
KEYS_AN_OLDER_AGENT_READS = {
    "config_revision",
    "config_id",
    "removed_lines",
    "sensor",
    "gpio",
}


class TestRollingBack:
    def test_the_new_settings_sit_beside_what_an_older_agent_reads_unchanged(self):
        with_both = judge_board_settings(BOARD_SETTINGS, {"deadManS": 900}).document
        without = judge(build_config_body(sensor={"kind": "none"})).document
        new_keys = {"board_settings", "leader_deadman_s"}
        assert set(with_both) - KEYS_AN_OLDER_AGENT_READS == new_keys
        assert {key: with_both[key] for key in KEYS_AN_OLDER_AGENT_READS & set(with_both)} == {
            key: without[key] for key in KEYS_AN_OLDER_AGENT_READS & set(without)
        }

    @pytest.mark.parametrize(
        "unknown_to_the_agent", [{"a_newer_agents_key": {"x": 1}}, {"board_settings": "damaged"}]
    )
    def test_a_key_it_cannot_read_does_not_cost_its_lines_or_its_hold_time(
        self, tmp_path, monkeypatch, unknown_to_the_agent
    ):
        monkeypatch.setenv("TEMPESTAS_NODE_ID", "bench")
        saved_file = tmp_path / "node-config.json"
        document = judge(build_config_body(sensor={"kind": "none"}, deadManS=900)).document
        save_settings(saved_file, {**document, **unknown_to_the_agent})
        config, problem = load_or_start_bare(ConfigSource(str(saved_file), str(saved_file)))
        assert problem is None
        assert config.gpio.lines == (16, 20)
        assert config.deadman_s == 900
        assert config.bus_settings is None
