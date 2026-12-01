import {
  buildSensorKey,
  type MetricKey,
  type Node,
  type QuietSensor,
  type Reading,
} from '@tempestas/domain';
import { listMetricsFor } from '../../shared/metrics';

export interface NodeSensor {
  key: string;
  sensorId: string;
  /** Null for a declared sensor with nothing in the last day. */
  reading: Reading | null;
  metrics: MetricKey[];
  isQuiet: boolean;
}

// Declared sensors too, so a probe that never came back is listed rather than silently missing.
export function buildNodeSensors(
  slug: string,
  node: Node | null,
  readings: readonly Reading[],
  quietSensors: readonly QuietSensor[],
): NodeSensor[] {
  const readingsBySensor = new Map(
    readings
      .filter((reading) => reading.nodeId === slug)
      .map((reading) => [reading.sensorId, reading]),
  );
  const quietSinceBySensor = new Map(
    quietSensors
      .filter((sensor) => sensor.nodeId === slug)
      .map((sensor) => [sensor.sensorId, sensor.lastReadingAt]),
  );
  const sensorIds = new Set([
    ...listDeclaredSensorIds(node),
    ...readingsBySensor.keys(),
  ]);

  return [...sensorIds]
    .map((sensorId) => {
      const reading = readingsBySensor.get(sensorId) ?? null;
      return {
        key: buildSensorKey({ nodeId: slug, sensorId }),
        sensorId,
        reading,
        metrics: reading ? listMetricsFor(reading, node) : [],
        isQuiet: isQuiet(reading, quietSinceBySensor.get(sensorId)),
      };
    })
    .sort((first, second) => first.key.localeCompare(second.key));
}

export function countQuietSensors(sensors: readonly NodeSensor[]): number {
  return sensors.filter((sensor) => sensor.isQuiet).length;
}

// A reading newer than the server's last word means the sensor is back, ahead of the next status.
function isQuiet(
  reading: Reading | null,
  quietSince: string | undefined,
): boolean {
  if (reading === null) return true;
  if (quietSince === undefined) return false;
  return Date.parse(reading.createdAt) <= Date.parse(quietSince);
}

function listDeclaredSensorIds(node: Node | null): string[] {
  return (node?.capabilities?.sensors ?? []).map((sensor) => sensor.sensorId);
}
