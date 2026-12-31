"""What a node says of its board in its hello, and when that is worth saying again."""

from __future__ import annotations

import json

import pytest

from tempestas_agent import gpio as gpio_backends
from tempestas_agent.agent import Agent
from tempestas_agent.board import BoardPaths, BusSettings
from tempestas_agent.board_report import (
    HELPER_ANSWER_WAIT_S,
    Board,
    BoardPlaces,
    ProbeFinder,
    is_same_report,
)
from tempestas_agent.board_requests import BoardFolder, RequestedAction
from tempestas_agent.board_settings import BoardSettings, render_boot_file
from tempestas_agent.config import AgentConfig, ProbeConfig, SensorConfig
from tempestas_agent.reboot_command import RebootOrders
from tempestas_agent.sensor import NoSensors
from test_agent import FakeClient, FakeClock

BOOT_FILE = b"dtparam=audio=on\n"
BOTH_BUSES = BusSettings(is_i2c_on=True, one_wire_pin=17)
FULL_SETTINGS = BoardSettings(is_i2c_on=True, one_wire_pin=17, boot_levels={5: 1})
PIPE_ROM = "28-0316a279d1ff"
TANK_ROM = "28-0316a279e0a4"


class Bench:
    def __init__(self, tmp_path, config: AgentConfig | None = None) -> None:
        self.folder = BoardFolder(tmp_path / "board")
        self.folder.requests_folder.mkdir(parents=True)
        self.boot_file = tmp_path / "config.txt"
        self.boot_file.write_bytes(BOOT_FILE)
        self.one_wire = tmp_path / "w1"
        self.i2c_device = tmp_path / "i2c-1"
        self.clock = FakeClock()
        self.config = config or AgentConfig(node_id="bench")
        self.board = Board(
            BoardPlaces(
                folder=self.folder,
                boot_file=self.boot_file,
                buses=BoardPaths(str(self.i2c_device), str(self.one_wire), (str(self.boot_file),)),
                one_wire_root=self.one_wire,
            ),
            clock=self.clock,
            find_chip_label=lambda: "pinctrl-bcm2835",
            read_model=lambda: "Raspberry Pi Zero W Rev 1.1",
            read_host_boot_id=lambda: "host-boot-1",
        )
        self.tmp_path = tmp_path

    def report(self) -> dict:
        return self.board.build_report(self.config, takes_leader_settings=True)

    def write_block(self, settings: BoardSettings) -> None:
        self.boot_file.write_bytes(render_boot_file(self.boot_file.read_bytes(), settings))

    def record_boot(self, block, boot_id: str = "host-boot-1") -> None:
        self.folder.boot_record_file.write_text(json.dumps({"bootId": boot_id, "block": block}))

    def turn_buses_on(self) -> None:
        self.i2c_device.touch()
        (self.one_wire / "w1_bus_master1").mkdir(parents=True)

    def add_probe(self, rom: str, millidegrees: int) -> None:
        folder = self.one_wire / rom
        folder.mkdir(parents=True, exist_ok=True)
        scratchpad = "50 05 55 05 7f 7e 81 66 57"
        (folder / "w1_slave").write_text(
            f"{scratchpad} : crc=57 YES\n{scratchpad} t={millidegrees}\n"
        )

    def answer_write(self, request_id: str, state: str, reason: str = "") -> None:
        self.folder.status_file(RequestedAction.WRITE).write_text(
            json.dumps({"request": request_id, "state": state, "reason": reason})
        )

    def make_agent(self) -> Agent:
        agent = Agent(
            self.config,
            FakeClient(),
            NoSensors(),
            gpio_backends.NoGpio(),
            clock=self.clock,
            saved_settings_path=str(self.tmp_path / "node-config.json"),
            this_board=self.board,
            reboot_orders=RebootOrders(self.tmp_path / "reboot-order.json"),
        )
        agent.on_connected()
        return agent


@pytest.fixture
def bench(tmp_path) -> Bench:
    return Bench(tmp_path)


def test_a_new_zero_w_says_what_it_is_and_that_nothing_is_on(bench):
    report = bench.report()
    assert report["model"] == "Raspberry Pi Zero W Rev 1.1"
    assert report["headerChip"] == "pinctrl-bcm2835"
    assert (report["isI2cOn"], report["oneWirePin"]) == (False, None)
    assert report["takesSettings"] is True
    assert report["isRebootNeeded"] is False
    assert "problem" not in report


class TestRebootNeeded:
    def test_a_block_this_boot_did_not_start_with_needs_a_reboot(self, bench):
        bench.record_boot(None)
        bench.write_block(FULL_SETTINGS)
        report = bench.report()
        assert report["isRebootNeeded"] is True
        assert report["bootLevels"] == []
        assert report["nextBootLevels"] == [{"pin": 5, "level": 1}]

    def test_changing_it_back_clears_it(self, bench):
        bench.record_boot(None)
        bench.write_block(FULL_SETTINGS)
        bench.write_block(BoardSettings())
        assert bench.report()["isRebootNeeded"] is False

    def test_a_record_of_an_earlier_boot_counts_for_nothing(self, bench):
        bench.record_boot(None, boot_id="host-boot-0")
        bench.write_block(FULL_SETTINGS)
        report = bench.report()
        assert report["isRebootNeeded"] is False
        assert report["bootLevels"] == [{"pin": 5, "level": 1}]

    def test_a_level_set_by_hand_is_told_from_one_it_wrote(self, bench):
        bench.boot_file.write_bytes(b"gpio=12=op,dh\n")
        bench.write_block(BoardSettings(boot_levels={5: 1}))
        report = bench.report()
        assert report["nextBootLevels"] == [{"pin": 5, "level": 1}, {"pin": 12, "level": 1}]
        assert report["bootLevelPinsSetByHand"] == [12]

    @pytest.mark.parametrize(
        "hand_set",
        [
            b"gpio=5=op,dh,ip\n",
            b"gpio=5=ip\n",
            b"gpio=5=op,dl\n",
            b"[pi4]\ngpio=5=op,dl\n[all]\n",
            b"gpio=5=op,dh\ngpio=5=ip\n",
            b"include relays.txt\n",
            b"gpio=five=op,dh\n",
        ],
    )
    def test_a_level_another_line_may_undo_is_never_reported_as_held(self, bench, hand_set):
        bench.write_block(BoardSettings(boot_levels={5: 1}))
        bench.boot_file.write_bytes(bench.boot_file.read_bytes() + hand_set)
        report = bench.report()
        assert (report["bootLevels"], report["nextBootLevels"]) == ([], [])

    @pytest.mark.parametrize(
        "hand_set", [b"gpio=12=op,dh,ip\n", b"gpio=12=op,dh\ngpio=12=op,dl\n", b"gpio=12=dh\n"]
    )
    def test_a_hand_set_line_that_may_not_hold_its_pin_is_not_a_level(self, bench, hand_set):
        bench.boot_file.write_bytes(hand_set)
        report = bench.report()
        assert (report["bootLevels"], report["bootLevelPinsSetByHand"]) == ([], [])


class TestBuses:
    def test_a_bus_still_missing_after_the_reboot_is_reported(self, bench):
        bench.write_block(FULL_SETTINGS)
        assert bench.report()["missingBuses"] == ["i2c", "one-wire"]
        bench.turn_buses_on()
        assert bench.report()["missingBuses"] == []

    def test_a_bus_waiting_for_its_reboot_is_not_missing(self, bench):
        bench.record_boot(None)
        bench.write_block(FULL_SETTINGS)
        assert bench.report()["missingBuses"] == []

    def test_the_running_pin_is_the_one_this_boot_started_with(self, bench):
        bench.write_block(BoardSettings(one_wire_pin=17))
        bench.turn_buses_on()
        block_at_boot = ["[all]", "dtoverlay=w1-gpio,gpiopin=17"]
        bench.record_boot(block_at_boot)
        bench.write_block(BoardSettings(one_wire_pin=22))
        assert bench.report()["oneWirePin"] == 17
        reserved = bench.board.read_reserved_pins("none", BusSettings(one_wire_pin=22))
        assert {17, 22} <= set(reserved)

    def test_buses_set_by_hand_are_reported_as_such(self, bench):
        bench.boot_file.write_bytes(b"dtparam=i2c_arm=on\ndtoverlay=w1-gpio\n")
        report = bench.report()
        assert report["isI2cSetByHand"] is True
        assert report["oneWirePinSetByHand"] == 4


class TestHelper:
    def test_with_no_helper_it_takes_neither_settings_nor_a_reboot(self, bench):
        bench.folder.requests_folder.rmdir()
        report = bench.report()
        assert (report["takesSettings"], report["takesReboot"]) == (False, False)

    def test_a_machine_configured_by_agent_toml_takes_only_a_reboot(self, bench):
        report = bench.board.build_report(bench.config, takes_leader_settings=False)
        assert (report["takesSettings"], report["takesReboot"]) == (False, True)

    def test_a_board_with_no_boot_file_takes_no_settings(self, bench):
        bench.boot_file.unlink()
        assert bench.report()["takesSettings"] is False

    def test_a_boot_file_it_could_not_write_is_a_problem_before_anyone_sends(self, bench):
        bench.boot_file.write_bytes(b"include relays.txt\n")
        assert "include relays.txt" in bench.report()["problem"]


class TestWriteProgress:
    @pytest.fixture
    def bench(self, tmp_path) -> Bench:
        config = AgentConfig(node_id="bench", config_id="config-1", bus_settings=BOTH_BUSES)
        return Bench(tmp_path, config)

    def test_waits_for_the_answer_to_its_own_configuration(self, bench):
        bench.answer_write("config-0", "refused", "an old reason")
        report = bench.report()
        assert report["isWriting"] is True
        assert "problem" not in report

    def test_reports_a_refusal_in_the_helpers_words(self, bench):
        bench.answer_write("config-1", "refused", 'config.txt has "gpio=5=op,dl"')
        report = bench.report()
        assert report["isWriting"] is False
        assert "gpio=5=op,dl" in report["problem"]

    def test_an_answer_that_never_comes_is_a_problem(self, bench):
        bench.report()
        bench.clock.advance(HELPER_ANSWER_WAIT_S)
        assert "has not answered" in bench.report()["problem"]

    def test_settings_from_an_older_leader_expect_no_answer(self, bench):
        config = AgentConfig(node_id="bench", config_id="config-1")
        report = bench.board.build_report(config, takes_leader_settings=True)
        assert report["isWriting"] is False


class TestProbes:
    def test_finds_every_probe_and_reads_those_nobody_named(self, bench):
        bench.add_probe(PIPE_ROM, 4312)
        bench.add_probe(TANK_ROM, 11625)
        bench.add_probe("28-00000", 9000)
        ProbeFinder(bench.board, lambda: {TANK_ROM}).look_once()
        assert bench.report()["probes"] == [
            {"rom": PIPE_ROM, "temperatureC": 4.31},
            {"rom": TANK_ROM, "temperatureC": None},
        ]

    def test_a_probe_that_reads_wrong_is_listed_with_no_temperature(self, bench):
        bench.add_probe(PIPE_ROM, 85_000)
        ProbeFinder(bench.board, set).look_once()
        assert bench.report()["probes"] == [{"rom": PIPE_ROM, "temperatureC": None}]

    def test_they_are_found_with_no_sensor_set(self, bench):
        agent = bench.make_agent()
        bench.add_probe(PIPE_ROM, 4312)
        ProbeFinder(bench.board, agent.list_named_roms).look_once()
        assert agent.build_hello_payload()["board"]["probes"][0]["rom"] == PIPE_ROM


def count_hellos(agent: Agent) -> int:
    return sum(topic.endswith("/hello") for topic in agent.client.topics())


class TestSayingItAgain:
    def test_a_probe_plugged_in_or_warmed_in_the_hand_is_news(self, bench):
        agent = bench.make_agent()
        agent.say_hello()
        finder = ProbeFinder(bench.board, agent.list_named_roms)

        bench.add_probe(PIPE_ROM, 19_000)
        finder.look_once()
        agent.report_changed_board()
        assert count_hellos(agent) == 2

        bench.add_probe(PIPE_ROM, 19_250)
        finder.look_once()
        agent.report_changed_board()
        assert count_hellos(agent) == 2

        bench.add_probe(PIPE_ROM, 24_000)
        finder.look_once()
        agent.report_changed_board()
        assert count_hellos(agent) == 3

    def test_a_named_probe_is_only_news_when_it_comes_or_goes(self, tmp_path):
        sensor = SensorConfig(kind="ds18b20", probes=(ProbeConfig(PIPE_ROM, "pipe"),))
        bench = Bench(tmp_path, AgentConfig(node_id="bench", sensor=sensor))
        agent = bench.make_agent()
        bench.add_probe(PIPE_ROM, 4000)
        ProbeFinder(bench.board, agent.list_named_roms).look_once()
        agent.say_hello()
        agent._temperatures_by_sensor["pipe"] = 9.5

        agent.report_changed_board()

        assert count_hellos(agent) == 1
        assert agent.build_hello_payload()["board"]["probes"] == [
            {"rom": PIPE_ROM, "temperatureC": 9.5}
        ]

    def test_says_nothing_while_disconnected(self, bench):
        agent = bench.make_agent()
        agent.on_disconnected()
        agent.report_changed_board()
        assert count_hellos(agent) == 0

    def test_a_board_it_cannot_describe_does_not_cost_the_hello(self, bench, monkeypatch):
        agent = bench.make_agent()

        def fail(*_arguments):
            raise RuntimeError("unexpected")

        monkeypatch.setattr(bench.board, "build_report", fail)
        agent.say_hello()
        assert count_hellos(agent) == 1
        assert "board" not in agent.build_hello_payload()


def test_no_report_equals_only_no_report():
    assert is_same_report(None, None)
    assert not is_same_report(None, {"probes": []})
