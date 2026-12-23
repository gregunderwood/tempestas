import {
  buildSensorKey,
  type MetricKey,
  type Node,
  type Reading,
  type SensorAddress,
  type SensorCalibration,
} from '@tempestas/domain';
import { listMetricsFor, METRIC_ORDER } from '../../shared/metrics';

export interface MetricCalibration {
  metric: MetricKey;
  /** The corrected value the rules act on; null when unknown or not read. */
  value: number | null;
  calibration: SensorCalibration | null;
}

export interface SensorRow extends SensorAddress {
  key: string;
  nodeName: string;
  /** The node's uuid, which the calibration path names; null for a node the page has not loaded. */
  nodeUuid: string | null;
  reading: Reading | null;
  metrics: MetricCalibration[];
}

// Every sensor that has reported, and any calibrated one too, so an offset never hides with its sensor.
export function buildSensorRows(
  readings: readonly Reading[],
  nodes: readonly Node[],
  calibrations: readonly SensorCalibration[],
): SensorRow[] {
  const readingsBySensor = new Map(
    readings.map((reading) => [buildSensorKey(reading), reading]),
  );
  const addresses = new Map<string, SensorAddress>(
    [...readings, ...calibrations].map((sensor) => [
      buildSensorKey(sensor),
      { nodeId: sensor.nodeId, sensorId: sensor.sensorId },
    ]),
  );
  const nodesBySlug = new Map(nodes.map((node) => [node.slug, node]));

  return [...addresses.entries()]
    .map(([key, address]) => {
      const node = nodesBySlug.get(address.nodeId) ?? null;
      const reading = readingsBySensor.get(key) ?? null;
      const sensorCalibrations = calibrations.filter(
        (calibration) => buildSensorKey(calibration) === key,
      );
      return {
        ...address,
        key,
        nodeName: node?.displayName ?? address.nodeId,
        nodeUuid: node?.id ?? null,
        reading,
        metrics: listShownMetrics(reading, node, sensorCalibrations).map(
          (metric) => ({
            metric,
            value: reading?.[metric] ?? null,
            calibration:
              sensorCalibrations.find(
                (calibration) => calibration.metric === metric,
              ) ?? null,
          }),
        ),
      };
    })
    .sort((first, second) => first.key.localeCompare(second.key));
}

export function findSensorRow(
  rows: readonly SensorRow[],
  sensor: SensorAddress,
): SensorRow | undefined {
  const key = buildSensorKey(sensor);
  return rows.find((row) => row.key === key);
}

function listShownMetrics(
  reading: Reading | null,
  node: Node | null,
  calibrations: readonly SensorCalibration[],
): MetricKey[] {
  const read = reading ? listMetricsFor(reading, node) : [];
  const calibrated = calibrations.map((calibration) => calibration.metric);
  return METRIC_ORDER.filter(
    (metric) => read.includes(metric) || calibrated.includes(metric),
  );
}
