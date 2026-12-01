"""The wall clock a node reads: the host's, or in a virtual environment its world's."""

from __future__ import annotations

import http.client
import json
import time
from datetime import UTC, datetime, timedelta

import pytest

from tempestas_agent import contract
from tempestas_agent import gpio as gpio_backends
from tempestas_agent.agent import Agent
from tempestas_agent.config import AgentConfig, ConfigError, GpioConfig, SensorConfig
from tempestas_agent.environment_clock import (
    VirtualEnvironmentClock,
    WorldClockReading,
    build_wall_clock,
    parse_world_clock_reading,
    read_system_time,
)
from tempestas_agent.sensor import SensorInfo, SimulatedSensor, SingleSensor
from tempestas_agent.world_client import WorldClient, WorldUnreachable

WORLD_URL = "http://127.0.0.1:7100"
WORLD_START = datetime(2026, 11, 1, 6, 30, tzinfo=UTC)
GARBLED_ANSWERS = [
    json.JSONDecodeError("Expecting value", "<html>", 0),
    http.client.IncompleteRead(b'{"sim_'),
    ValueError("unparseable sim_time"),
]
BACKGROUND_FOLLOW_INTERVAL_S = 0.01
WAIT_LIMIT_S = 2.0


class FakeMonotonic:
    def __init__(self) -> None:
        self.seconds = 500.0

    def __call__(self) -> float:
        return self.seconds


class FakeWorld:
    def __init__(self) -> None:
        self.reading = WorldClockReading(WORLD_START, 1.0)
        self.is_answering = True
        self.opened_urls: list[str] = []

    def read_world_clock(self) -> WorldClockReading:
        if not self.is_answering:
            raise WorldUnreachable("GET /clock -> connection refused")
        return self.reading

    def open(self, url: str) -> FakeWorld:
        self.opened_urls.append(url)
        return self

    def read_clock(self) -> dict:
        reading = self.read_world_clock()
        return {"sim_time": reading.world_time.isoformat(), "speed": reading.speed}


@pytest.fixture
def world() -> FakeWorld:
    return FakeWorld()


@pytest.fixture
def monotonic() -> FakeMonotonic:
    return FakeMonotonic()


def follow(world: FakeWorld, monotonic: FakeMonotonic) -> VirtualEnvironmentClock:
    return VirtualEnvironmentClock(world.read_world_clock, monotonic=monotonic)


class GarbledOnceReader:
    """Answers the first reading, garbles the second, then answers truthfully again."""

    def __init__(self, world: FakeWorld, garbled_answer: Exception) -> None:
        self._world = world
        self._garbled_answer = garbled_answer
        self._readings_taken = 0

    def __call__(self) -> WorldClockReading:
        self._readings_taken += 1
        if self._readings_taken == 2:
            raise self._garbled_answer
        return self._world.read_world_clock()


def wait_until(is_done) -> bool:
    deadline = time.monotonic() + WAIT_LIMIT_S
    while time.monotonic() < deadline:
        if is_done():
            return True
        time.sleep(BACKGROUND_FOLLOW_INTERVAL_S)
    return False


class TestVirtualEnvironmentClock:
    def test_starts_at_the_worlds_time_not_the_hosts(self, world, monotonic):
        assert follow(world, monotonic)() == WORLD_START

    def test_runs_on_at_real_speed_between_readings(self, world, monotonic):
        clock = follow(world, monotonic)
        monotonic.seconds += 90
        assert clock() == WORLD_START + timedelta(seconds=90)

    def test_runs_at_the_worlds_speed(self, world, monotonic):
        world.reading = WorldClockReading(WORLD_START, 60.0)
        clock = follow(world, monotonic)
        monotonic.seconds += 1
        assert clock() == WORLD_START + timedelta(minutes=1)

    def test_follows_a_jump_at_its_next_reading(self, world, monotonic):
        clock = follow(world, monotonic)
        world.reading = WorldClockReading(WORLD_START + timedelta(hours=4), 1.0)
        clock.refresh()
        assert clock() == WORLD_START + timedelta(hours=4)

    def test_never_runs_backwards(self, world, monotonic):
        clock = follow(world, monotonic)
        monotonic.seconds += 5
        before = clock()
        world.reading = WorldClockReading(before - timedelta(milliseconds=40), 1.0)
        clock.refresh()
        assert clock() == before
        monotonic.seconds += 1
        assert clock() == before + timedelta(milliseconds=960)

    def test_refuses_to_start_without_a_first_reading(self, world, monotonic):
        world.is_answering = False
        with pytest.raises(WorldUnreachable):
            follow(world, monotonic)

    def test_carries_on_from_its_last_reading_while_the_world_is_away(self, world, monotonic):
        clock = follow(world, monotonic)
        world.is_answering = False
        monotonic.seconds += 10
        clock.refresh()
        assert clock() == WORLD_START + timedelta(seconds=10)

    @pytest.mark.parametrize(
        "garbled_answer", GARBLED_ANSWERS, ids=lambda answer: type(answer).__name__
    )
    def test_follows_a_jump_after_the_world_answers_garbage(self, world, monotonic, garbled_answer):
        clock = VirtualEnvironmentClock(
            GarbledOnceReader(world, garbled_answer), monotonic=monotonic
        )
        world.reading = WorldClockReading(WORLD_START + timedelta(hours=4), 1.0)
        clock.refresh()
        assert clock() == WORLD_START
        clock.refresh()
        assert clock() == WORLD_START + timedelta(hours=4)

    def test_keeps_following_in_the_background_after_garbage(self, world):
        clock = VirtualEnvironmentClock(GarbledOnceReader(world, GARBLED_ANSWERS[0]))
        world.reading = WorldClockReading(WORLD_START + timedelta(days=30), 1.0)
        clock.follow_in_background(interval_s=BACKGROUND_FOLLOW_INTERVAL_S)
        try:
            assert wait_until(lambda: clock() >= WORLD_START + timedelta(days=30))
        finally:
            clock.stop_following()


class GarbledResponse:
    def __init__(self, garbled_answer: Exception) -> None:
        self._garbled_answer = garbled_answer

    def __enter__(self) -> GarbledResponse:
        return self

    def __exit__(self, *exception_details) -> None:
        return None

    def read(self) -> bytes:
        if isinstance(self._garbled_answer, json.JSONDecodeError):
            return b"<html>not the clock</html>"
        raise self._garbled_answer


class TestWorldClient:
    @pytest.mark.parametrize(
        "garbled_answer",
        [json.JSONDecodeError("Expecting value", "<html>", 0), http.client.IncompleteRead(b"{")],
        ids=lambda answer: type(answer).__name__,
    )
    def test_a_garbled_answer_reads_as_an_unreachable_world(self, monkeypatch, garbled_answer):
        monkeypatch.setattr(
            "urllib.request.urlopen",
            lambda request, timeout: GarbledResponse(garbled_answer),
        )
        with pytest.raises(WorldUnreachable, match="garbled answer"):
            WorldClient(WORLD_URL).read_clock()


class TestParseWorldClockReading:
    def test_reads_the_worlds_answer(self):
        reading = parse_world_clock_reading(
            {"sim_time": "2026-10-31T23:30:00.250000-07:00", "speed": 1.0}
        )
        assert reading.world_time == WORLD_START + timedelta(milliseconds=250)
        assert reading.speed == 1.0

    @pytest.mark.parametrize(
        "body",
        [
            {"speed": 1},
            {"sim_time": "2026-10-31T23:30:00", "speed": 1},
            {"sim_time": "2026-11-01T06:30:00Z"},
            {"sim_time": "2026-11-01T06:30:00Z", "speed": 0},
            {"sim_time": "2026-11-01T06:30:00Z", "speed": True},
            {"sim_time": "2026-11-01T06:30:00Z", "speed": "60"},
            [],
        ],
    )
    def test_refuses_a_reading_rather_than_guess_a_time(self, body):
        with pytest.raises(WorldUnreachable):
            parse_world_clock_reading(body)


class TestBuildWallClock:
    def test_is_the_hosts_clock_with_no_clock_url(self):
        assert build_wall_clock(AgentConfig(node_id="bench")) is read_system_time

    def test_follows_the_world_in_a_virtual_environment(self, world):
        config = AgentConfig(node_id="bench", environment="sandbox", clock_url=WORLD_URL)
        clock = build_wall_clock(config, open_world=world.open)
        clock.stop_following()
        assert world.opened_urls == [WORLD_URL]
        assert clock() >= WORLD_START

    # The second layer: a config built without load() must still never follow a virtual clock.
    def test_a_production_agent_refuses_a_clock_url_without_reading_it(self, world):
        config = AgentConfig(node_id="bench", clock_url=WORLD_URL)
        with pytest.raises(ConfigError, match="a production agent follows only its own clock"):
            build_wall_clock(config, open_world=world.open)
        assert world.opened_urls == []


class TestAgentReadsItsWallClock:
    def _agent(self, wall_clock) -> Agent:
        gpio = gpio_backends.SimulatedGpio()
        gpio.claim((16,), {16: 1})
        config = AgentConfig(
            node_id="bench",
            environment="sandbox",
            sensor=SensorConfig(kind="simulated", sensor_id="scd4x-v"),
            gpio=GpioConfig(lines=(16,), failsafe={16: 1}),
        )
        sensor = SingleSensor(
            SimulatedSensor(gpio=gpio),
            SensorInfo("scd4x-v", "scd4x", ("temperature", "humidity", "co2")),
        )
        return Agent(config, None, sensor, gpio, wall_clock=wall_clock)

    def _command(self, expires_at: datetime) -> bytes:
        return json.dumps(
            {
                "schema": contract.SCHEMAS["gpioSet"],
                "node": "bench",
                "ts": "2026-11-01T06:30:00Z",
                "id": "cmd-1",
                "issuedBy": "ctl",
                "expiresAt": expires_at.isoformat().replace("+00:00", "Z"),
                "lines": [{"pin": 16, "level": 0}],
            }
        ).encode()

    def test_stamps_what_it_says_with_its_environments_time(self):
        agent = self._agent(lambda: WORLD_START)
        assert agent.build_status_payload("online")["ts"] == "2026-11-01T06:30:00Z"

    def test_obeys_a_command_that_is_live_by_its_environments_time(self):
        agent = self._agent(lambda: WORLD_START)
        expires_at = WORLD_START + timedelta(seconds=15)
        result = agent.on_command(self._command(expires_at), is_retained=False)
        assert result is not None and result["ok"] is True

    def test_refuses_a_command_expired_by_its_environments_time(self):
        agent = self._agent(lambda: WORLD_START + timedelta(hours=4))
        agent.client = RecordingClient()
        expires_at = WORLD_START + timedelta(seconds=15)
        assert agent.on_command(self._command(expires_at), is_retained=False) is None


class RecordingClient:
    def publish(self, topic, payload, qos=0, retain=False):
        return Delivered()


class Delivered:
    rc = 0

    def is_published(self) -> bool:
        return True
