import {
  CalibrationMethod,
  NodeStatus,
  type Node,
  type Reading,
  type SensorCalibration,
} from '@tempestas/domain';

export function sensorNode(overrides: Partial<Node> = {}): Node {
  return {
    id: 'sim-pi-uuid',
    slug: 'sim-pi',
    displayName: 'Sim Pi',
    kind: 'rpi',
    status: NodeStatus.Admitted,
    online: true,
    capabilities: {
      contractVersion: 1,
      sensors: [
        {
          sensorId: 'scd4x-0',
          kind: 'scd4x',
          metrics: ['temperature', 'humidity', 'co2'],
          sampleIntervalMs: 10_000,
        },
      ],
      hasRtc: false,
    },
    ...overrides,
  } as unknown as Node;
}

export function sensorReading(overrides: Partial<Reading> = {}): Reading {
  return {
    id: 'reading-1',
    nodeId: 'sim-pi',
    sensorId: 'scd4x-0',
    temperature: 21.2,
    humidity: 55.2,
    co2: 812,
    createdAt: '2026-12-21T12:00:00.000Z',
    ...overrides,
  };
}

export function sensorCalibration(
  overrides: Partial<SensorCalibration> = {},
): SensorCalibration {
  return {
    nodeId: 'sim-pi',
    sensorId: 'scd4x-0',
    metric: 'temperature',
    offset: -0.3,
    method: CalibrationMethod.SameMedium,
    setAt: '2026-12-21T12:00:00.000Z',
    ...overrides,
  };
}

export const SIM_ESP32: Node = sensorNode({
  id: 'sim-esp32-uuid',
  slug: 'sim-esp32',
  displayName: 'Sim ESP32',
  capabilities: {
    contractVersion: 1,
    sensors: [
      {
        sensorId: 'scd4x-1',
        kind: 'scd4x',
        metrics: ['temperature', 'humidity', 'co2'],
        sampleIntervalMs: 10_000,
      },
    ],
    hasRtc: false,
  },
});

export const SIM_ESP32_READING: Reading = sensorReading({
  id: 'reading-2',
  nodeId: 'sim-esp32',
  sensorId: 'scd4x-1',
  temperature: 20.6,
});
