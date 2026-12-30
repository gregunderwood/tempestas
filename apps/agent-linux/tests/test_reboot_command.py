"""A reboot order: fresh, from the bound leader, never retained, and acted on once."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from tempestas_agent import contract
from tempestas_agent import gpio as gpio_backends
from tempestas_agent.__main__ import build_subscriptions
from tempestas_agent.agent import Agent
from tempestas_agent.board_report import Board, BoardPlaces
from tempestas_agent.board_requests import BoardFolder, RequestedAction
from tempestas_agent.config import AgentConfig, GpioConfig
from tempestas_agent.reboot_command import RebootOrders, judge_reboot_command
from tempestas_agent.sensor import NoSensors
from test_agent import FakeClient, FakeClock

LEADER = "tempestas-leader"
NOW = datetime(2026, 12, 26, 12, 0, tzinfo=UTC)
AN_HOUR_S = 3600.0


def build_order(**overrides) -> dict:
    order = {
        "schema": contract.SCHEMAS["reboot"],
        "node": "bench",
        "ts": NOW.isoformat(),
        "id": "reboot-1",
        "issuedBy": LEADER,
        "expiresAt": (NOW + timedelta(seconds=30)).isoformat(),
    }
    return {**order, **overrides}


def judge(order: dict, **context):
    arguments = {"is_retained": False, "bound_controller": LEADER, "now": NOW, **context}
    return judge_reboot_command(json.dumps(order).encode(), **arguments)


class TestJudging:
    def test_accepts_a_fresh_order_from_the_bound_leader(self):
        verdict = judge(build_order())
        assert verdict.is_accepted
        assert verdict.order_id == "reboot-1"

    @pytest.mark.parametrize(
        ("order", "context", "alarm"),
        [
            ({}, {"is_retained": True}, contract.AlarmCode.RETAINED_COMMAND_DROPPED),
            (
                {"expiresAt": (NOW - timedelta(seconds=1)).isoformat()},
                {},
                contract.AlarmCode.COMMAND_EXPIRED,
            ),
            ({"issuedBy": "laptop"}, {}, contract.AlarmCode.CONTROLLER_CONFLICT),
            ({}, {"bound_controller": None}, None),
            ({"schema": "reboot/2"}, {}, None),
            ({"expiresAt": None}, {}, None),
            ({"id": None}, {}, None),
            ({"id": "../../etc/passwd"}, {}, None),
        ],
        ids=[
            "retained",
            "expired",
            "from another controller",
            "before any controller is bound",
            "of another major",
            "that never expires",
            "with no id",
            "with an id no file can carry",
        ],
    )
    def test_refuses_an_order(self, order, context, alarm):
        verdict = judge(build_order(**order), **context)
        assert not verdict.is_accepted
        assert verdict.alarm == alarm

    def test_an_empty_payload_is_ignored(self):
        verdict = judge_reboot_command(b"", is_retained=True, bound_controller=LEADER, now=NOW)
        assert not verdict.is_accepted
        assert verdict.alarm is None


class Bench:
    def __init__(self, tmp_path, uptime_s: float = AN_HOUR_S, is_simulated: bool = False) -> None:
        self.folder = BoardFolder(tmp_path / "board")
        self.folder.requests_folder.mkdir(parents=True, exist_ok=True)
        self.order_file = tmp_path / "reboot-order.json"
        self.gpio = gpio_backends.SimulatedGpio()
        self.gpio.claim((5,), {5: 0})
        self.agent = Agent(
            AgentConfig(node_id="bench", gpio=GpioConfig(lines=(5,), failsafe={5: 0})),
            FakeClient(),
            NoSensors(),
            self.gpio,
            clock=FakeClock(),
            is_simulated=is_simulated,
            this_board=None if is_simulated else build_board(self.folder, tmp_path),
            reboot_orders=RebootOrders(self.order_file),
            read_seconds_since_boot=lambda: uptime_s,
        )
        self.agent.bound_controller = LEADER

    def deliver(self, order_id: str = "reboot-1", is_retained: bool = False) -> None:
        expires_at = (datetime.now(UTC) + timedelta(seconds=30)).isoformat()
        order = build_order(id=order_id, expiresAt=expires_at)
        self.agent.on_reboot(json.dumps(order).encode(), is_retained=is_retained)

    def take_request(self) -> str | None:
        request_file = self.folder.request_file(RequestedAction.REBOOT)
        if not request_file.exists():
            return None
        request_id = request_file.read_text().strip()
        request_file.unlink()
        return request_id

    def read_last_answer(self) -> dict | None:
        hellos = [
            payload for topic, payload, _, _ in self.agent.client.published if "/hello" in topic
        ]
        return hellos[-1]["board"].get("rebootAnswer") if hellos else None


def build_board(folder: BoardFolder, tmp_path) -> Board:
    return Board(
        BoardPlaces(folder=folder, boot_file=tmp_path / "config.txt", one_wire_root=tmp_path),
        find_chip_label=lambda: "pinctrl-bcm2835",
        read_model=lambda: "Raspberry Pi Zero W Rev 1.1",
        read_host_boot_id=lambda: "host-boot-1",
    )


class TestCarryingOut:
    def test_asks_the_helper_once_and_says_so_in_a_hello(self, tmp_path):
        bench = Bench(tmp_path)
        bench.deliver()
        assert bench.take_request() == "reboot-1"
        assert bench.read_last_answer() == {"id": "reboot-1", "accepted": True}

    def test_a_repeat_is_ignored_even_by_the_agent_that_starts_after_the_reboot(self, tmp_path):
        bench = Bench(tmp_path)
        bench.deliver()
        bench.take_request()
        bench.deliver()
        assert bench.take_request() is None

        after_the_reboot = Bench(tmp_path)
        after_the_reboot.deliver()
        assert after_the_reboot.take_request() is None

    def test_an_earlier_order_is_still_known_after_a_later_one(self, tmp_path):
        bench = Bench(tmp_path)
        bench.deliver("reboot-1")
        bench.deliver("reboot-2")
        bench.take_request()
        bench.deliver("reboot-1")
        assert bench.take_request() is None

    def test_records_the_order_before_it_asks(self, tmp_path):
        bench = Bench(tmp_path)
        recorded_when_asked = []
        bench.agent.board.request = lambda action, order_id: recorded_when_asked.append(
            json.loads(bench.order_file.read_text())["id"]
        )
        bench.deliver()
        assert recorded_when_asked == ["reboot-1"]

    def test_an_order_it_cannot_record_is_not_carried_out(self, tmp_path):
        bench = Bench(tmp_path)
        bench.agent.reboot_orders = RebootOrders(tmp_path / "missing" / "order.json")
        bench.deliver()
        assert bench.take_request() is None

    def test_leaves_its_lines_as_they_are(self, tmp_path):
        bench = Bench(tmp_path)
        bench.gpio.write(5, 1)
        bench.deliver()
        assert bench.gpio.level(5) == 1
        assert not bench.gpio.is_closed

    def test_a_retained_order_raises_an_alarm_and_asks_nothing(self, tmp_path):
        bench = Bench(tmp_path)
        bench.deliver(is_retained=True)
        assert bench.take_request() is None
        (alarm,) = [
            payload for topic, payload, _, _ in bench.agent.client.published if "/alarm" in topic
        ]
        assert alarm["code"] == contract.AlarmCode.RETAINED_COMMAND_DROPPED

    def test_refuses_soon_after_a_boot(self, tmp_path):
        bench = Bench(tmp_path, uptime_s=60)
        bench.deliver()
        assert bench.take_request() is None
        assert bench.read_last_answer()["accepted"] is False
        assert "60 s ago" in bench.read_last_answer()["reason"]

    def test_refuses_during_an_update(self, tmp_path):
        bench = Bench(tmp_path)
        bench.agent._installing_command_id = "update-1"
        bench.deliver()
        assert bench.take_request() is None
        assert "update" in bench.read_last_answer()["reason"]

    def test_refuses_while_the_boot_file_is_still_to_be_written(self, tmp_path):
        bench = Bench(tmp_path)
        bench.agent.board.request(RequestedAction.WRITE, "config-1")
        bench.deliver()
        assert bench.take_request() is None

    def test_a_simulated_agent_never_reboots_its_host(self, tmp_path):
        bench = Bench(tmp_path, is_simulated=True)
        bench.deliver()
        assert bench.take_request() is None
        assert "board" not in bench.agent.build_hello_payload()

    def test_passes_on_the_helpers_refusal(self, tmp_path):
        bench = Bench(tmp_path)
        bench.deliver()
        bench.folder.status_file(RequestedAction.REBOOT).write_text(
            json.dumps({"request": "reboot-1", "state": "refused", "reason": "upgrading"})
        )
        answer = bench.agent.build_hello_payload()["board"]["rebootAnswer"]
        assert answer == {"id": "reboot-1", "accepted": False, "reason": "upgrading"}


def test_subscribes_to_its_own_reboot_topic():
    topics = dict(build_subscriptions("bench"))
    assert topics[contract.build_reboot_topic("bench")] == 1
