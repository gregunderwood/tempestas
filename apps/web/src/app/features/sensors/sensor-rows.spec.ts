import { buildSensorRows, findSensorRow } from './sensor-rows';
import {
  SIM_ESP32,
  SIM_ESP32_READING,
  sensorCalibration,
  sensorNode,
  sensorReading,
} from './sensor-fixtures';

describe('buildSensorRows', () => {
  it('lists every sensor that has reported, by node, with its offset per metric', () => {
    const rows = buildSensorRows(
      [SIM_ESP32_READING, sensorReading()],
      [sensorNode(), SIM_ESP32],
      [sensorCalibration()],
    );

    expect(rows.map((row) => row.key)).toEqual([
      'sim-esp32/scd4x-1',
      'sim-pi/scd4x-0',
    ]);
    const simPi = rows[1];
    expect(simPi).toEqual(
      expect.objectContaining({
        nodeName: 'Sim Pi',
        nodeUuid: 'sim-pi-uuid',
      }),
    );
    expect(
      simPi.metrics.map((metric) => [
        metric.metric,
        metric.value,
        metric.calibration?.offset ?? null,
      ]),
    ).toEqual([
      ['temperature', 21.2, -0.3],
      ['humidity', 55.2, null],
      ['co2', 812, null],
    ]);
  });

  it('keeps a calibrated sensor whose readings are gone, so its offset is never hidden', () => {
    const rows = buildSensorRows([], [sensorNode()], [sensorCalibration()]);

    expect(rows).toHaveLength(1);
    expect(rows[0].reading).toBeNull();
    expect(rows[0].metrics).toEqual([
      expect.objectContaining({ metric: 'temperature', value: null }),
    ]);
  });

  it('shows only the metrics a probe reads', () => {
    const probe = sensorReading({
      nodeId: 'patji',
      sensorId: 'pipes',
      humidity: null,
      co2: null,
    });

    const [row] = buildSensorRows([probe], [], []);

    expect(row.metrics.map((metric) => metric.metric)).toEqual(['temperature']);
    expect(row.nodeName).toBe('patji');
    expect(row.nodeUuid).toBeNull();
  });

  it('finds a row by its sensor', () => {
    const rows = buildSensorRows([sensorReading()], [sensorNode()], []);
    expect(
      findSensorRow(rows, { nodeId: 'sim-pi', sensorId: 'scd4x-0' })?.key,
    ).toBe('sim-pi/scd4x-0');
  });
});
