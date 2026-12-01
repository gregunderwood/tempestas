"""The world's clock, which every server and agent in its virtual environment follows."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import datetime, timedelta

import pytest

from tempestas_sim.clock import SimClock
from tempestas_sim.server import LOCAL_TZ, Simulation, create_server
from tempestas_sim.world import World

# BC's last change, on 2026-03-08, before it kept daylight time all year.
HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE = datetime(2026, 3, 8, 1, 30, tzinfo=LOCAL_TZ)


class FakeMonotonic:
    def __init__(self) -> None:
        self.seconds = 0.0

    def __call__(self) -> float:
        return self.seconds


def test_a_jump_goes_forward_across_the_dst_change() -> None:
    clock = SimClock(HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE, monotonic=FakeMonotonic())
    clock.jump(60)
    assert clock.now().astimezone(LOCAL_TZ).isoformat() == "2026-03-08T03:30:00-07:00"


def test_a_jump_back_is_refused_so_no_follower_sees_time_run_backwards() -> None:
    clock = SimClock(HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE, monotonic=FakeMonotonic())
    with pytest.raises(ValueError, match="only goes forward"):
        clock.jump(-1)
    assert clock.now() == HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE


def test_the_clock_crosses_the_dst_change_in_utc_without_a_gap() -> None:
    monotonic = FakeMonotonic()
    clock = SimClock(HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE, monotonic=monotonic)
    monotonic.seconds = timedelta(hours=1).total_seconds()
    local = clock.now().astimezone(LOCAL_TZ)
    assert (local.hour, local.minute, local.utcoffset()) == (3, 30, timedelta(hours=-7))


@pytest.fixture
def world_url() -> Iterator[str]:
    # Reading the clock never touches the world, so none is built.
    unbuilt_world = World.__new__(World)
    simulation = Simulation(
        unbuilt_world, SimClock(HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE, speed=1.0)
    )
    server = create_server(simulation, "127.0.0.1", 0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def test_get_clock_answers_the_time_and_speed_followers_read(world_url: str) -> None:
    with urllib.request.urlopen(f"{world_url}/clock") as response:
        body = json.loads(response.read())
    assert body["speed"] == 1.0
    assert datetime.fromisoformat(body["sim_time"]) >= HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE


def post_clock(world_url: str, body: dict) -> int:
    request = urllib.request.Request(
        f"{world_url}/clock",
        data=json.dumps(body).encode(),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def read_speed(world_url: str) -> float:
    with urllib.request.urlopen(f"{world_url}/clock") as response:
        return json.loads(response.read())["speed"]


def test_a_refused_jump_leaves_the_speed_as_it_was(world_url: str) -> None:
    assert post_clock(world_url, {"speed": 60, "jump_minutes": -5}) == 400
    assert read_speed(world_url) == 1.0


def test_a_refused_speed_leaves_the_time_unjumped() -> None:
    clock = SimClock(HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE, monotonic=FakeMonotonic())
    with pytest.raises(ValueError, match="speed must be positive"):
        clock.adjust(speed=0, jump_minutes=60)
    assert clock.now() == HALF_PAST_ONE_BEFORE_THE_SPRING_CHANGE
