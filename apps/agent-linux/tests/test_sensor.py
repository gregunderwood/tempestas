"""The SCD4x decode path, which is where a wrong number becomes a wrong decision."""

from __future__ import annotations

import logging
import sys
import types

import pytest

from tempestas_agent.contract import AlarmCode
from tempestas_agent.gpio import SimulatedGpio
from tempestas_agent.sensor import (
    FAILED_READS_BEFORE_ALARM,
    Scd4xSensor,
    SensorInfo,
    SimulatedSensor,
    SingleSensor,
    convert_humidity,
    convert_temperature,
    crc8,
    decode_words,
    encode_temperature_offset,
)

# Command words from the datasheet, written out so a typo in the driver's table would show.
STOP_PERIODIC = 0x3F86
START_PERIODIC = 0x21B1
GET_SERIAL = 0x3682
GET_TEMPERATURE_OFFSET = 0x2318
SET_TEMPERATURE_OFFSET = 0x241D
SET_ALTITUDE = 0x2427
GET_DATA_READY = 0xE4B8
READ_MEASUREMENT = 0xEC05
# The 4.00 C factory default offset.
FACTORY_OFFSET_WORD = 0x05DA
DATA_READY_WORD = 0x8006
DATA_NOT_READY_WORD = 0x8000
# 800 ppm, about 21.5 C and 55 %.
MEASUREMENT_WORDS = [800, 0x6667, 0x8CCC]
REMOTE_IO_ERROR = 121
NOT_READY_READ_COUNT = 5


def test_crc8_matches_the_datasheet_example():
    assert crc8([0xBE, 0xEF]) == 0x92


def test_decode_words_verifies_every_crc():
    good = [0xBE, 0xEF, 0x92, 0xBE, 0xEF, 0x92]
    assert decode_words(good) == [0xBEEF, 0xBEEF]


# Flaky I2C is the normal failure on a long STEMMA cable; a corrupted word must raise.
def test_decode_words_raises_on_a_bad_crc():
    with pytest.raises(OSError, match="CRC mismatch"):
        decode_words([0xBE, 0xEF, 0x00])


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(0, -45.0), (65535, 130.0), (32768, 42.5)],
)
def test_temperature_conversion(raw, expected):
    assert convert_temperature(raw) == pytest.approx(expected, abs=0.01)


@pytest.mark.parametrize(("raw", "expected"), [(0, 0.0), (65535, 100.0), (32768, 50.0)])
def test_humidity_conversion(raw, expected):
    assert convert_humidity(raw) == pytest.approx(expected, abs=0.01)


class TestSimulatedSensor:
    def test_produces_a_plausible_reading(self):
        reading = SimulatedSensor().read()
        assert reading.temperature_c.valid
        assert 0 < reading.co2_ppm.value < 5000

    # The closed loop is what makes "burner on -> CO2 climbs" observable with no hardware.
    def test_co2_climbs_while_the_burner_line_is_energised(self):
        gpio = SimulatedGpio()
        gpio.claim((16, 20), {16: 1, 20: 1})
        sensor = SimulatedSensor(gpio=gpio)

        before = sensor.read().co2_ppm.value
        gpio.write(16, 0)  # active-LOW: 0 energises
        for _sample_number in range(5):
            after = sensor.read().co2_ppm.value
        assert after > before


class FakeBus:
    """Records the command words written, so the startup ORDER can be asserted."""

    def __init__(self, replies: dict[int, list[int]] | None = None):
        self.commands: list[int] = []
        self._replies = replies or {}
        self._pending: list[int] = []
        self.is_closed = False

    def i2c_rdwr(self, message):
        if getattr(message, "is_read", False):
            message.words = self._pending
            return
        command = (message.frame[0] << 8) | message.frame[1]
        self.commands.append(command)
        self._pending = self._replies.get(command, [0x0000])

    def close(self):
        self.is_closed = True


class FakeWriteMessage:
    is_read = False

    def __init__(self, frame):
        self.frame = frame


class FakeReadMessage:
    is_read = True

    def __init__(self, length):
        self.length = length
        self.words: list[int] = []

    def __iter__(self):
        for word in self.words:
            high_byte, low_byte = (word >> 8) & 0xFF, word & 0xFF
            yield from (high_byte, low_byte, crc8([high_byte, low_byte]))


def install_fake_bus(monkeypatch, bus: FakeBus):
    """Stand in for smbus2, which is not importable in a meaningful way here."""
    fake_smbus2 = types.SimpleNamespace(
        SMBus=lambda _bus_number: bus,
        i2c_msg=types.SimpleNamespace(
            write=lambda _address, frame: FakeWriteMessage(frame),
            read=lambda _address, length: FakeReadMessage(length),
        ),
    )
    monkeypatch.setitem(sys.modules, "smbus2", fake_smbus2)


# The SCD4x NACKs every configuration command once measuring, so all of it happens before.
class TestScd4xStartupOrder:
    def test_configures_and_reads_back_before_measurement_starts(self, monkeypatch):
        bus = FakeBus(
            replies={
                GET_SERIAL: [0x5FD9, 0x0B07, 0x3B7A],
                GET_TEMPERATURE_OFFSET: [FACTORY_OFFSET_WORD],
            }
        )
        install_fake_bus(monkeypatch, bus)

        sensor = Scd4xSensor(bus=1, address=0x62, offset_c=6.0, altitude_m=600)
        sensor.start()

        start_periodic = bus.commands.index(START_PERIODIC)
        for name, command in [
            ("stop_periodic", STOP_PERIODIC),
            ("set_temperature_offset", SET_TEMPERATURE_OFFSET),
            ("set_altitude", SET_ALTITUDE),
            ("get_temperature_offset", GET_TEMPERATURE_OFFSET),
        ]:
            assert bus.commands.index(command) < start_periodic, f"{name} must precede measurement"

        assert sensor.serial == "5fd90b073b7a"
        assert sensor.applied_offset_c == pytest.approx(4.0, abs=0.01)

    # Never trusted to persist: the old system's driver never called persist_settings.
    def test_writes_the_offset_even_though_it_may_already_be_set(self, monkeypatch):
        bus = FakeBus(
            replies={
                GET_SERIAL: [0x0001, 0x0002, 0x0003],
                GET_TEMPERATURE_OFFSET: [FACTORY_OFFSET_WORD],
            }
        )
        install_fake_bus(monkeypatch, bus)

        Scd4xSensor(bus=1, address=0x62, offset_c=6.0, altitude_m=None).start()
        assert SET_TEMPERATURE_OFFSET in bus.commands

    def test_no_offset_configured_means_no_write(self, monkeypatch):
        bus = FakeBus(replies={GET_SERIAL: [0x0001, 0x0002, 0x0003], GET_TEMPERATURE_OFFSET: [0]})
        install_fake_bus(monkeypatch, bus)

        Scd4xSensor(bus=1, address=0x62, offset_c=None, altitude_m=None).start()
        assert SET_TEMPERATURE_OFFSET not in bus.commands

    def test_offset_encoding_matches_the_datasheet_scaling(self):
        assert encode_temperature_offset(4.0) == FACTORY_OFFSET_WORD
        assert encode_temperature_offset(6.0) == round(6.0 * 65535 / 175)


class FlakyBus(FakeBus):
    """A bus whose transfers raise while the wire is loose, as smbus2 does on a NACK."""

    def __init__(self):
        super().__init__(
            replies={GET_DATA_READY: [DATA_READY_WORD], READ_MEASUREMENT: MEASUREMENT_WORDS}
        )
        self.is_wire_loose = False

    def stop_measuring(self):
        self._replies[GET_DATA_READY] = [DATA_NOT_READY_WORD]

    def i2c_rdwr(self, message):
        if self.is_wire_loose:
            raise OSError(REMOTE_IO_ERROR, "Remote I/O error")
        super().i2c_rdwr(message)


def start_flaky_sensor(monkeypatch) -> tuple[Scd4xSensor, FlakyBus]:
    bus = FlakyBus()
    install_fake_bus(monkeypatch, bus)
    sensor = Scd4xSensor(bus=1, address=0x62, offset_c=None, altitude_m=None, monotonic=lambda: 0.0)
    sensor.start()
    return sensor, bus


def read_with_the_wire_loose(sensor: Scd4xSensor, bus: FlakyBus, read_count: int) -> list:
    bus.is_wire_loose = True
    readings = [sensor.read() for _read_number in range(read_count)]
    bus.is_wire_loose = False
    return readings


class TestScd4xFailedReads:
    def test_a_failed_read_skips_the_sample_and_the_next_one_reads(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)

        assert read_with_the_wire_loose(sensor, bus, read_count=1) == [None]
        reading = sensor.read()

        assert reading.co2_ppm.value == 800
        assert sensor.take_alarms() == []

    def test_a_run_of_failed_reads_alarms_once_and_clears_when_reads_return(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)

        readings = read_with_the_wire_loose(sensor, bus, read_count=FAILED_READS_BEFORE_ALARM + 5)
        [raised] = sensor.take_alarms()
        sensor.read()
        [cleared] = sensor.take_alarms()

        assert set(readings) == {None}
        assert (raised.code, raised.is_cleared) == (AlarmCode.I2C_NACK, False)
        assert "Remote I/O error" in raised.message
        assert (cleared.code, cleared.is_cleared) == (AlarmCode.I2C_NACK, True)
        assert f"after {FAILED_READS_BEFORE_ALARM + 5} failed reads" in cleared.message

    def test_a_chip_that_answers_but_never_has_data_keeps_its_alarm(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)

        read_with_the_wire_loose(sensor, bus, read_count=FAILED_READS_BEFORE_ALARM)
        [raised] = sensor.take_alarms()
        bus.stop_measuring()
        readings = [sensor.read() for _read_number in range(NOT_READY_READ_COUNT)]

        assert raised.is_cleared is False
        assert readings == [None] * NOT_READY_READ_COUNT
        assert sensor.take_alarms() == []

    def test_a_run_too_short_to_alarm_clears_nothing(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)

        read_with_the_wire_loose(sensor, bus, read_count=FAILED_READS_BEFORE_ALARM - 1)
        sensor.read()

        assert sensor.take_alarms() == []

    def test_a_run_of_failed_reads_logs_as_it_starts_and_ends(self, monkeypatch, caplog):
        sensor, bus = start_flaky_sensor(monkeypatch)

        with caplog.at_level(logging.INFO, logger="tempestas.agent.sensor"):
            read_with_the_wire_loose(sensor, bus, read_count=10)
            sensor.read()

        messages = [record.getMessage() for record in caplog.records]
        assert len(messages) == 2
        assert "its sample is skipped" in messages[0]
        assert "reading again after 10 failed reads" in messages[1]

    def test_the_sensor_set_hands_the_alarm_over_once(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)
        sensor_set = SingleSensor(sensor, SensorInfo("scd4x", "scd4x", ("co2",)))

        bus.is_wire_loose = True
        sample_cycles = [sensor_set.read_all() for _cycle in range(FAILED_READS_BEFORE_ALARM)]

        assert sample_cycles == [[]] * FAILED_READS_BEFORE_ALARM
        assert len(sensor_set.take_alarms()) == 1
        assert sensor_set.take_alarms() == []

    # scd4x_check tallies bus errors apart from not-ready, so it reads the way that still raises.
    def test_the_measurement_read_for_tools_still_raises(self, monkeypatch):
        sensor, bus = start_flaky_sensor(monkeypatch)
        bus.is_wire_loose = True

        with pytest.raises(OSError, match="Remote I/O error"):
            sensor.read_measurement()
