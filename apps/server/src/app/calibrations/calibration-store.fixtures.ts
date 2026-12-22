import {
  buildSensorKey,
  type CalibrationChange,
  type MetricKey,
  type SensorCalibration,
} from '@tempestas/domain';
import type { TimedValue } from './calibration-proposal';
import type {
  CalibrationStore,
  CalibrationWrite,
  KnownNode,
  TimeWindow,
} from './calibration-store';

export const SIM_PI: KnownNode = {
  id: '00000000-0000-4000-8000-0000000000a1',
  slug: 'sim-pi',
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
};

export const PATJI: KnownNode = {
  id: '00000000-0000-4000-8000-0000000000a2',
  slug: 'patji',
  capabilities: { contractVersion: 1, sensors: [], hasRtc: false },
};

// The database's part, in memory: what a sensor reported and what is calibrated.
export class InMemoryCalibrationStore implements Pick<
  CalibrationStore,
  keyof CalibrationStore
> {
  readonly calibrations = new Map<string, SensorCalibration>();
  readonly changes: CalibrationChange[] = [];
  private readonly samplesBySensor = new Map<string, TimedValue[]>();

  constructor(private readonly nodes: readonly KnownNode[] = [SIM_PI, PATJI]) {}

  report(nodeSlug: string, sensorId: string, samples: TimedValue[]): void {
    this.samplesBySensor.set(
      buildSensorKey({ nodeId: nodeSlug, sensorId }),
      samples,
    );
  }

  async listCalibrations(): Promise<SensorCalibration[]> {
    return [...this.calibrations.values()];
  }

  async listChanges(limit: number): Promise<CalibrationChange[]> {
    return [...this.changes].reverse().slice(0, limit);
  }

  async findNodeBySlug(slug: string): Promise<KnownNode | null> {
    return this.nodes.find((node) => node.slug === slug) ?? null;
  }

  async findNodeById(id: string): Promise<KnownNode | null> {
    return this.nodes.find((node) => node.id === id) ?? null;
  }

  async hasSensorReported(node: KnownNode, sensorId: string): Promise<boolean> {
    return this.samplesBySensor.has(
      buildSensorKey({ nodeId: node.slug, sensorId }),
    );
  }

  async readRawSamples(
    node: KnownNode,
    sensorId: string,
    _metric: MetricKey,
    window: TimeWindow,
  ): Promise<TimedValue[]> {
    const samples =
      this.samplesBySensor.get(
        buildSensorKey({ nodeId: node.slug, sensorId }),
      ) ?? [];
    return samples.filter(
      (sample) => sample.at >= window.from && sample.at <= window.to,
    );
  }

  async saveChanges(
    writes: readonly CalibrationWrite[],
    at: Date,
  ): Promise<CalibrationChange[]> {
    const changes: CalibrationChange[] = [];
    for (const write of writes) {
      const key = `${write.node.slug}/${write.sensorId}/${write.metric}`;
      const oldOffset = this.calibrations.get(key)?.offset ?? null;
      if (write.newOffset === null && oldOffset === null) continue;
      if (write.newOffset === null) this.calibrations.delete(key);
      else
        this.calibrations.set(key, {
          nodeId: write.node.slug,
          sensorId: write.sensorId,
          metric: write.metric,
          offset: write.newOffset,
          method: write.method,
          setAt: at.toISOString(),
        });
      changes.push({
        nodeId: write.node.slug,
        sensorId: write.sensorId,
        metric: write.metric,
        oldOffset,
        newOffset: write.newOffset,
        method: write.method,
        changedAt: at.toISOString(),
      });
    }
    this.changes.push(...changes);
    return changes;
  }
}
