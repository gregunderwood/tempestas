import type { Node, Reading } from '@tempestas/domain';
import { buildNodeSensors, countQuietSensors } from './node-sensors';

function probe(sensorId: string, nodeId = 'patji'): Reading {
  return {
    id: sensorId,
    nodeId,
    sensorId,
    temperature: 4,
    humidity: null,
    co2: null,
    createdAt: '2026-12-01T19:36:32.000Z',
  };
}

function declaring(...sensorIds: string[]): Node {
  return {
    capabilities: {
      contractVersion: 1,
      hasRtc: true,
      sensors: sensorIds.map((sensorId) => ({
        sensorId,
        kind: 'ds18b20',
        metrics: ['temperature' as const],
        sampleIntervalMs: 10_000,
      })),
    },
  } as Node;
}

describe('buildNodeSensors', () => {
  it('marks a sensor the server calls quiet, and keeps its last reading', () => {
    const sensors = buildNodeSensors(
      'patji',
      declaring('pipes', 'air-1'),
      [probe('pipes'), probe('air-1')],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: probe('pipes').createdAt,
        },
      ],
    );
    expect(
      sensors.map((sensor) => [
        sensor.sensorId,
        sensor.isQuiet,
        sensor.reading?.id,
      ]),
    ).toEqual([
      ['air-1', false, 'air-1'],
      ['pipes', true, 'pipes'],
    ]);
  });

  it('trusts a reading that arrived after the server called the sensor quiet', () => {
    const [sensor] = buildNodeSensors(
      'patji',
      declaring('pipes'),
      [{ ...probe('pipes'), createdAt: '2026-12-01T19:50:00.000Z' }],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: probe('pipes').createdAt,
        },
      ],
    );
    expect(sensor.isQuiet).toBe(false);
  });

  it("says why a quiet sensor is out, in words, from the server's status", () => {
    const [sensor] = buildNodeSensors(
      'patji',
      declaring('pipes'),
      [probe('pipes')],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: probe('pipes').createdAt,
          reason: 'PROBE_MISSING',
        },
      ],
    );
    expect(sensor).toMatchObject({
      isQuiet: true,
      reason: 'not found on the 1-wire bus: check its wiring',
    });
  });

  it('drops the reason once a newer reading shows the sensor is back', () => {
    const [sensor] = buildNodeSensors(
      'patji',
      declaring('pipes'),
      [{ ...probe('pipes'), createdAt: '2026-12-01T19:50:00.000Z' }],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: probe('pipes').createdAt,
          reason: 'PROBE_MISSING',
        },
      ],
    );
    expect(sensor).toMatchObject({ isQuiet: false, reason: null });
  });

  it('lists a declared sensor with no reading as quiet', () => {
    const [sensor] = buildNodeSensors('patji', declaring('pipes'), [], []);
    expect(sensor).toMatchObject({
      sensorId: 'pipes',
      reading: null,
      isQuiet: true,
    });
    expect(sensor.metrics).toEqual([]);
  });

  it('says why a declared sensor with no reading in the last day is out', () => {
    const [sensor] = buildNodeSensors(
      'patji',
      declaring('pipes'),
      [],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: null,
          reason: 'PROBE_MISSING',
        },
      ],
    );
    expect(sensor).toMatchObject({
      reading: null,
      isQuiet: true,
      reason: 'not found on the 1-wire bus: check its wiring',
    });
  });

  it('keeps a sensor quiet when its only reading on the page is older than the day', () => {
    const [sensor] = buildNodeSensors(
      'patji',
      declaring('pipes'),
      [probe('pipes')],
      [
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: null,
          reason: 'PROBE_MISSING',
        },
      ],
    );
    expect(sensor).toMatchObject({
      isQuiet: true,
      reason: 'not found on the 1-wire bus: check its wiring',
    });
  });

  it('ignores another node with a sensor of the same name', () => {
    const sensors = buildNodeSensors(
      'patji',
      declaring('air'),
      [probe('air', 'braize')],
      [
        {
          nodeId: 'braize',
          sensorId: 'air',
          lastReadingAt: probe('air').createdAt,
        },
      ],
    );
    expect(sensors).toHaveLength(1);
    expect(sensors[0].reading).toBeNull();
  });

  it('counts the quiet ones', () => {
    const sensors = buildNodeSensors(
      'patji',
      declaring('pipes', 'air-1', 'air-2'),
      [probe('air-2')],
      [],
    );
    expect(countQuietSensors(sensors)).toBe(2);
  });
});
