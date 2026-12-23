import {
  buildSensorKey,
  type MetricKey,
  type Node,
  type QuietSensor,
  type Reading,
  type SensorCalibration,
} from '@tempestas/domain';
import { listMetricsFor, METRIC_ORDER } from '../../shared/metrics';
import { describeQuietReason } from '../../shared/quiet-sensors/refusal-words';

export interface NodeSensor {
  key: string;
  sensorId: string;
  /** Null for a declared sensor with nothing in the last day. */
  reading: Reading | null;
  metrics: MetricKey[];
  isQuiet: boolean;
  /** Why the node says it has no reading, in words; null while it says nothing or reads. */
  reason: string | null;
  /** The offsets every reading of this sensor carries, in metric order. */
  calibrations: SensorCalibration[];
}

// Declared sensors too, so a probe that never came back is listed rather than silently missing.
export function buildNodeSensors(
  slug: string,
  node: Node | null,
  readings: readonly Reading[],
  quietSensors: readonly QuietSensor[],
  calibrations: readonly SensorCalibration[] = [],
): NodeSensor[] {
  const readingsBySensor = new Map(
    readings
      .filter((reading) => reading.nodeId === slug)
      .map((reading) => [reading.sensorId, reading]),
  );
  const quietSensorsById = new Map(
    quietSensors
      .filter((sensor) => sensor.nodeId === slug)
      .map((sensor) => [sensor.sensorId, sensor]),
  );
  const sensorIds = new Set([
    ...listDeclaredSensorIds(node),
    ...readingsBySensor.keys(),
  ]);

  return [...sensorIds]
    .map((sensorId) => {
      const reading = readingsBySensor.get(sensorId) ?? null;
      const quietSensor = quietSensorsById.get(sensorId);
      const isSensorQuiet = isQuiet(reading, quietSensor?.lastReadingAt);
      return {
        key: buildSensorKey({ nodeId: slug, sensorId }),
        sensorId,
        reading,
        metrics: reading ? listMetricsFor(reading, node) : [],
        isQuiet: isSensorQuiet,
        reason:
          isSensorQuiet && quietSensor
            ? describeQuietReason(quietSensor)
            : null,
        calibrations: listCalibrationsOf(slug, sensorId, calibrations),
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
  quietSince: string | null | undefined,
): boolean {
  if (reading === null) return true;
  if (quietSince === undefined) return false;
  // The page may still hold a reading from before the day began, so only the next status can clear it.
  if (quietSince === null) return true;
  return Date.parse(reading.createdAt) <= Date.parse(quietSince);
}

function listDeclaredSensorIds(node: Node | null): string[] {
  return (node?.capabilities?.sensors ?? []).map((sensor) => sensor.sensorId);
}

function listCalibrationsOf(
  slug: string,
  sensorId: string,
  calibrations: readonly SensorCalibration[],
): SensorCalibration[] {
  return calibrations
    .filter(
      (calibration) =>
        calibration.nodeId === slug && calibration.sensorId === sensorId,
    )
    .sort(
      (first, second) =>
        METRIC_ORDER.indexOf(first.metric) -
        METRIC_ORDER.indexOf(second.metric),
    );
}
