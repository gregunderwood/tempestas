"""Replaying a snapshot's recorded readings: open loop, at their own times, gaps kept as gaps."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from tempestas_sim.clock import SimClock
from tempestas_sim.compare_transitions import (
    Window,
    list_recorded_transitions,
    list_virtual_transitions,
    render_side_by_side,
)
from tempestas_sim.environment_plan import plan_environment
from tempestas_sim.heated_zones import load_heated_zones
from tempestas_sim.replay import (
    RecordedReading,
    Recording,
    Replay,
    find_coldest_night,
    find_night_end,
    find_night_holding,
    read_recorded_reading,
    read_recordings,
)
from tempestas_sim.sample_site import SAMPLE_PATH
from tempestas_sim.server import Simulation
from tempestas_sim.site_snapshot import SiteSnapshot, SnapshotError, read_site_snapshot
from tempestas_sim.world import Model, World

SIM_ROOT = Path(__file__).resolve().parents[1]
MODEL = Model.load(SIM_ROOT / "greenhouse-model.json")
HEATED_ZONES = load_heated_zones(SIM_ROOT / "heated-zones-model.json")
VANCOUVER = ZoneInfo("America/Vancouver")
LONDON = ZoneInfo("Europe/London")
MINUTES_PER_HOUR = 60
SAMPLE_COLDEST_NIGHT_START = datetime(2026, 11, 14, 18, 0, tzinfo=VANCOUVER)
SAMPLE_COLDEST_NIGHT_END = datetime(2026, 11, 15, 8, 0, tzinfo=VANCOUVER)
SAMPLE_COLDEST_READING_AT = datetime(2026, 11, 15, 12, 45, tzinfo=UTC)
SAMPLE_READING_INTERVAL = timedelta(minutes=15)
PIPES_SENSOR_ID = "pipes"
STALE_SENSOR_MAX_AGE = timedelta(seconds=120)
CHOSEN_START = datetime(2026, 11, 20, 23, 0, tzinfo=VANCOUVER)
CHOSEN_START_NIGHT = datetime(2026, 11, 20, 18, 0, tzinfo=VANCOUVER)


class FakeMonotonic:
    def __init__(self) -> None:
        self.seconds = 0.0

    def __call__(self) -> float:
        return self.seconds


def build_utc_time(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 11, 20, hour, minute, tzinfo=UTC)


def recorded(moment: datetime, temperature_c: float) -> RecordedReading:
    return RecordedReading(
        recorded_at=moment, temperature_c=temperature_c, humidity_pct=None, co2_ppm=None
    )


def record_every_ten_minutes(
    first: datetime, count: int, temperature_c: float = 5.0
) -> list[RecordedReading]:
    return [
        recorded(first + timedelta(minutes=10 * index), temperature_c) for index in range(count)
    ]


@pytest.fixture(scope="module")
def sample_snapshot() -> SiteSnapshot:
    return read_site_snapshot(SAMPLE_PATH)


@pytest.fixture(scope="module")
def sample_plan(sample_snapshot):
    return plan_environment(sample_snapshot, MODEL, HEATED_ZONES)


@pytest.fixture(scope="module")
def sample_replay(sample_snapshot, sample_plan) -> Replay:
    recordings = read_recordings(SAMPLE_PATH, sample_plan.positions_by_recorded_sensor)
    return Replay(recordings, find_coldest_night(sample_snapshot, recordings, VANCOUVER))


def build_replaying_simulation(sample_plan, replay: Replay, start: datetime) -> Simulation:
    world = World(
        sample_plan.extend_model(MODEL),
        sample_plan.fixtures,
        heated_zones=sample_plan.extend_heated_zones(HEATED_ZONES),
    )
    return Simulation(world, SimClock(start, monotonic=FakeMonotonic()), replay)


def test_a_recording_reads_as_its_newest_reading_at_or_before_the_moment() -> None:
    recording = Recording(record_every_ten_minutes(build_utc_time(2), 3, temperature_c=4.0))

    assert recording.read_at(build_utc_time(2, 15)).recorded_at == build_utc_time(2, 10)
    assert recording.read_at(build_utc_time(2, 0)).recorded_at == build_utc_time(2, 0)


def test_nothing_is_read_before_the_recording_starts() -> None:
    assert (
        Recording(record_every_ten_minutes(build_utc_time(2), 3)).read_at(build_utc_time(1, 59))
        is None
    )


def test_a_stretch_longer_than_one_and_a_half_usual_intervals_is_a_gap_not_the_last_value() -> None:
    readings = record_every_ten_minutes(build_utc_time(2), 4) + record_every_ten_minutes(
        build_utc_time(4), 4
    )
    recording = Recording(readings)

    assert recording.gap_after == timedelta(minutes=15)
    assert recording.read_at(build_utc_time(2, 44)).recorded_at == build_utc_time(2, 30)
    assert recording.read_at(build_utc_time(2, 46)) is None
    assert recording.read_at(build_utc_time(4, 5)).recorded_at == build_utc_time(4, 0)


def test_a_site_gap_longer_than_the_stale_limit_but_under_three_intervals_reads_as_a_gap() -> None:
    site_gap = timedelta(minutes=25)
    assert STALE_SENSOR_MAX_AGE < site_gap < 3 * timedelta(minutes=10)
    before_gap = record_every_ten_minutes(build_utc_time(2), 4)
    after_gap = record_every_ten_minutes(before_gap[-1].recorded_at + site_gap, 4)
    recording = Recording(before_gap + after_gap)

    assert recording.read_at(before_gap[-1].recorded_at + timedelta(minutes=20)) is None


def test_a_single_reading_has_no_usual_interval_so_reads_only_at_its_own_moment() -> None:
    recording = Recording(record_every_ten_minutes(build_utc_time(2), 1))

    assert recording.gap_after == timedelta(0)
    assert recording.read_at(build_utc_time(2)).recorded_at == build_utc_time(2)
    assert recording.read_at(build_utc_time(2, 1)) is None


def test_after_the_recording_ends_every_sensor_is_a_gap() -> None:
    assert (
        Recording(record_every_ten_minutes(build_utc_time(2), 3)).read_at(build_utc_time(5)) is None
    )


def test_every_placed_sensor_gets_its_recording(sample_plan) -> None:
    recordings = read_recordings(SAMPLE_PATH, sample_plan.positions_by_recorded_sensor)

    assert set(recordings) == set(sample_plan.positions_by_recorded_sensor.values())
    assert all(
        recording.gap_after == 1.5 * SAMPLE_READING_INTERVAL for recording in recordings.values()
    )


def test_the_coldest_night_is_the_first_whole_night_holding_the_lowest_reading(
    sample_replay,
) -> None:
    night = sample_replay.night

    assert night.start == SAMPLE_COLDEST_NIGHT_START
    assert night.end == SAMPLE_COLDEST_NIGHT_END
    assert night.coldest_c == 2.7


def test_a_chosen_start_replays_the_night_that_holds_it(sample_snapshot, sample_replay) -> None:
    night = find_night_holding(CHOSEN_START, sample_snapshot, sample_replay.recordings, VANCOUVER)

    assert night.start == CHOSEN_START_NIGHT
    assert night.end == datetime(2026, 11, 21, 8, 0, tzinfo=VANCOUVER)
    assert night.start != sample_replay.night.start


@pytest.mark.parametrize(
    "chosen_start",
    [
        pytest.param(datetime(2026, 11, 20, 12, 0, tzinfo=VANCOUVER), id="midday"),
        pytest.param(datetime(2026, 11, 14, 3, 0, tzinfo=VANCOUVER), id="before the history"),
        pytest.param(datetime(2026, 11, 28, 22, 0, tzinfo=VANCOUVER), id="past the history"),
    ],
)
def test_a_chosen_start_in_no_whole_night_of_the_history_is_refused(
    chosen_start, sample_snapshot, sample_replay
) -> None:
    with pytest.raises(SnapshotError):
        find_night_holding(chosen_start, sample_snapshot, sample_replay.recordings, VANCOUVER)


def test_a_night_cut_short_by_the_history_is_never_chosen() -> None:
    snapshot = SiteSnapshot(
        header={
            "historyFrom": build_utc_time(4).isoformat(),
            "historyTo": build_utc_time(20).isoformat(),
        }
    )
    # 04:00 UTC is 20:00 the evening before in Vancouver, a night the history starts inside.
    recordings = {
        "shed-pi-pipes": Recording(
            [recorded(build_utc_time(4), -9.0), recorded(build_utc_time(12), 1.0)]
        )
    }

    with pytest.raises(SnapshotError):
        find_coldest_night(snapshot, recordings, VANCOUVER)


def test_a_night_ends_at_eight_by_the_wall_clock_across_a_daylight_saving_change() -> None:
    evening_before_fall_back = datetime(2026, 10, 24, 18, 0, tzinfo=LONDON)

    night_end = find_night_end(evening_before_fall_back)

    assert night_end == datetime(2026, 10, 25, 8, 0, tzinfo=LONDON)
    assert night_end.astimezone(UTC) - evening_before_fall_back.astimezone(UTC) == timedelta(
        hours=15
    )


def test_a_replaying_sensor_reports_what_was_recorded_at_that_moment(
    sample_plan, sample_replay
) -> None:
    simulation = build_replaying_simulation(sample_plan, sample_replay, SAMPLE_COLDEST_NIGHT_START)
    pipes = next(
        position
        for (_node, sensor_id), position in sample_plan.positions_by_recorded_sensor.items()
        if sensor_id == PIPES_SENSOR_ID
    )

    reading = simulation.read_position(pipes)

    expected = sample_replay.read(pipes, SAMPLE_COLDEST_NIGHT_START)
    assert reading["temperature_c"] == expected.temperature_c
    assert reading["recorded_at"] == expected.recorded_at.isoformat()
    assert "is_gap" not in reading


def test_a_clock_jump_through_the_night_reaches_its_coldest_reading(
    sample_plan, sample_replay
) -> None:
    simulation = build_replaying_simulation(sample_plan, sample_replay, SAMPLE_COLDEST_NIGHT_START)
    coldest_moment = SAMPLE_COLDEST_READING_AT

    simulation.clock.jump(
        (
            coldest_moment.astimezone(UTC) - SAMPLE_COLDEST_NIGHT_START.astimezone(UTC)
        ).total_seconds()
        / 60
    )

    reading = simulation.read_position(sample_replay.night.coldest_position)
    assert reading["temperature_c"] == sample_replay.night.coldest_c
    assert datetime.fromisoformat(reading["recorded_at"]) == coldest_moment


def test_readings_ignore_the_relays_in_a_replay(sample_plan, sample_replay) -> None:
    simulation = build_replaying_simulation(sample_plan, sample_replay, SAMPLE_COLDEST_NIGHT_START)
    position = sample_replay.night.coldest_position
    before = simulation.read_position(position)["temperature_c"]

    for fixture in sample_plan.fixtures:
        simulation.set_level(fixture.node_id, fixture.pin, fixture.on_level)

    assert simulation.read_position(position)["temperature_c"] == before


def test_past_the_end_of_the_recording_a_replaying_sensor_is_a_gap(
    sample_plan, sample_replay, sample_snapshot
) -> None:
    history_to = datetime.fromisoformat(sample_snapshot.header["historyTo"])
    simulation = build_replaying_simulation(
        sample_plan, sample_replay, history_to + timedelta(hours=1)
    )

    assert simulation.read_position(sample_replay.night.coldest_position)["is_gap"] is True


def test_the_world_says_its_readings_are_recorded_and_which_night(
    sample_plan, sample_replay
) -> None:
    simulation = build_replaying_simulation(sample_plan, sample_replay, SAMPLE_COLDEST_NIGHT_START)

    world = simulation.take_snapshot()

    assert world["readings"] == "recorded"
    assert world["replayed_night"]["start"] == SAMPLE_COLDEST_NIGHT_START.isoformat()


def test_a_closed_loop_world_says_its_readings_are_simulated(sample_plan) -> None:
    world = World(
        sample_plan.extend_model(MODEL),
        sample_plan.fixtures,
        heated_zones=sample_plan.extend_heated_zones(HEATED_ZONES),
    )
    simulation = Simulation(world, SimClock(SAMPLE_COLDEST_NIGHT_START, monotonic=FakeMonotonic()))

    snapshot = simulation.take_snapshot()

    assert snapshot["readings"] == "simulated"
    assert "replayed_night" not in snapshot


def test_the_recorded_transitions_of_a_night_are_those_inside_it() -> None:
    window = Window(SAMPLE_COLDEST_NIGHT_START, SAMPLE_COLDEST_NIGHT_END)

    transitions = list_recorded_transitions(SAMPLE_PATH, window)

    assert [(transition.role, transition.state) for transition in transitions] == [
        ("heat_tape", "on"),
        ("heat_tape", "off"),
        ("heater", "on"),
        ("heater", "off"),
    ]


def test_virtual_transitions_are_read_from_the_api_and_listed_beside_the_recorded() -> None:
    window = Window(SAMPLE_COLDEST_NIGHT_START, SAMPLE_COLDEST_NIGHT_END)
    recorded_transitions = list_recorded_transitions(SAMPLE_PATH, window)
    api_rows = [
        {
            "nodeId": "shed-pi",
            "pin": 6,
            "role": "heat_tape",
            "energised": True,
            "observedAt": "2026-11-15T08:30:00.000Z",
        },
        {
            "nodeId": "shed-pi",
            "pin": 6,
            "role": "heat_tape",
            "energised": None,
            "observedAt": "2026-11-15T20:00:00.000Z",
        },
    ]

    virtual = list_virtual_transitions(api_rows, window)
    lines = render_side_by_side(recorded_transitions, virtual, VANCOUVER)

    virtual_line, recorded_line = lines[1], lines[2]
    assert len(virtual) == 1, "a transition outside the night is left out"
    assert len(lines) == 1 + len(recorded_transitions) + len(virtual)
    assert virtual_line.split()[2:] == recorded_line.split()[2:] == ["shed-pi:6", "heat_tape", "on"]
    assert virtual_line.index(" on") > recorded_line.index(" on"), "virtual has its own column"


def test_a_replay_sends_what_the_sensor_said_so_its_calibration_is_not_added_twice() -> None:
    reading = read_recorded_reading(
        {
            "created_at": "2026-12-21T03:00:00+00:00",
            "temperature": 13.08,
            "raw_temperature": 12.75,
            "humidity": None,
            "raw_humidity": None,
            "co2": 812,
            "raw_co2": None,
        }
    )

    assert (reading.temperature_c, reading.humidity_pct, reading.co2_ppm) == (12.75, None, 812)
