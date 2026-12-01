"""The sandbox backends must be no more forgiving than the hardware ones."""

from __future__ import annotations

import pytest

from tempestas_agent.gpio import GpioUnavailable, WorldGpio
from tempestas_agent.sensor import WorldSensor, WorldSensorPlacement, WorldSensors
from tempestas_agent.world_client import WorldUnreachable


class FakeClient:
    def __init__(self, site=None, is_failing=False):
        self.site = site or {"co2_ppm": 1200.0, "temperature_c": 24.0, "humidity_pct": 55.0}
        self.is_failing = is_failing
        self.writes: list[tuple[str, int, int]] = []

    def read_site(self, position):
        if self.is_failing:
            raise WorldUnreachable("down")
        return dict(self.site, position=position)

    def set_level(self, node_id, pin, level):
        if self.is_failing:
            raise WorldUnreachable("down")
        self.writes.append((node_id, pin, level))


def test_claim_pushes_the_failsafe_level_to_the_world() -> None:
    # Real hardware claims at the failsafe level, so the world has to start there too.
    client = FakeClient()
    gpio = WorldGpio("greenhouse", client)
    gpio.claim((21, 26), {21: 1, 26: 0})

    assert ("greenhouse", 21, 1) in client.writes
    assert ("greenhouse", 26, 0) in client.writes, "BCM 26 is active-HIGH; its OFF is 0"


def test_an_unmanaged_pin_is_refused_before_it_reaches_the_world() -> None:
    client = FakeClient()
    gpio = WorldGpio("elantris", client)
    gpio.claim((5,), {5: 1})
    client.writes.clear()

    with pytest.raises(GpioUnavailable):
        gpio.write(6, 0)
    assert client.writes == [], "a refused pin must not reach the world either"


def test_a_bad_level_is_refused() -> None:
    gpio = WorldGpio("elantris", FakeClient())
    gpio.claim((5,), {5: 1})
    with pytest.raises(ValueError):
        gpio.write(5, 2)


def test_an_unreachable_world_fails_the_write_rather_than_lying() -> None:
    client = FakeClient()
    gpio = WorldGpio("elantris", client)
    gpio.claim((5,), {5: 1})
    client.is_failing = True

    with pytest.raises(GpioUnavailable):
        gpio.write(5, 0)


def test_failsafe_never_raises_even_when_the_world_is_gone() -> None:
    client = FakeClient()
    gpio = WorldGpio("elantris", client)
    gpio.claim((5,), {5: 1})
    gpio.write(5, 0)
    client.is_failing = True

    gpio.failsafe()  # must not raise
    gpio.close()  # must not raise
    assert gpio.level(5) == 1, "local state still went safe"


def test_sensor_reports_invalid_rather_than_inventing_a_reading() -> None:
    sensor = WorldSensor(FakeClient(is_failing=True), "canopy")
    reading = sensor.read()

    assert reading is not None
    assert reading.co2_ppm.valid is False
    assert reading.co2_ppm.value is None
    assert "unreachable" in (reading.co2_ppm.reason or "")


def test_sensor_applies_its_offset_like_the_real_one() -> None:
    client = FakeClient(site={"co2_ppm": 900.0, "temperature_c": 24.0, "humidity_pct": 50.0})
    assert WorldSensor(client, "canopy").read().temperature_c.value == 24.0
    assert WorldSensor(client, "canopy", offset_c=4.0).read().temperature_c.value == 20.0


def test_position_is_carried_through() -> None:
    client = FakeClient()
    assert "canopy" in WorldSensor(client, "canopy").describe()


PIPES = WorldSensorPlacement("pipes", "ds18b20", "shed-pi-pipes", ("temperature",))
CANOPY = WorldSensorPlacement("scd4x-0", "scd4x", "canopy", ("temperature", "humidity", "co2"))


def test_world_sensors_announce_what_the_real_sensors_measure() -> None:
    sensors = WorldSensors(FakeClient(), (PIPES, CANOPY)).sensors()

    assert [(sensor.sensor_id, sensor.kind, sensor.metrics) for sensor in sensors] == [
        ("pipes", "ds18b20", ("temperature",)),
        ("scd4x-0", "scd4x", ("temperature", "humidity", "co2")),
    ]


def test_each_world_sensor_reads_its_own_position() -> None:
    readings = dict(WorldSensors(FakeClient(), (PIPES, CANOPY)).read_all())

    assert readings["scd4x-0"].co2_ppm.value == 1200.0
    assert readings["pipes"].temperature_c.value == 24.0


def test_a_probe_reports_no_co2_even_where_the_world_has_some() -> None:
    [(_, reading)] = WorldSensors(FakeClient(), (PIPES,)).read_all()

    assert reading.co2_ppm.valid is False
    assert reading.humidity_pct.valid is False


def test_a_metric_the_world_cannot_give_is_unmeasured_not_invented() -> None:
    client = FakeClient(site={"temperature_c": 4.5})
    [(_, reading)] = WorldSensors(client, (CANOPY,)).read_all()

    assert reading.temperature_c.value == 4.5
    assert reading.co2_ppm.valid is False


def test_world_sensors_report_an_unreachable_world_as_invalid() -> None:
    [(_, reading)] = WorldSensors(FakeClient(is_failing=True), (PIPES,)).read_all()

    assert reading.temperature_c.valid is False
    assert "unreachable" in (reading.co2_ppm.reason or "")


def test_a_gap_in_a_replayed_recording_publishes_nothing_for_that_sensor() -> None:
    client = FakeClient(site={"is_gap": True})
    assert WorldSensors(client, (PIPES, CANOPY)).read_all() == []


def test_a_single_world_sensor_publishes_nothing_in_a_gap() -> None:
    assert WorldSensor(FakeClient(site={"is_gap": True}), PIPES.position).read() is None
