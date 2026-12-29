import { Injectable } from '@nestjs/common';
import {
  buildSensorKey,
  type SensorAddress,
  type SensorCalibration,
} from '@tempestas/domain';
import { NO_OFFSETS, type MetricOffsets } from './apply-calibration';
import { CalibrationStore } from './calibration-store';

type OffsetsBySensor = ReadonlyMap<string, MetricOffsets>;

// Held in memory, so ingest asks the database once rather than once per reading; every change forgets it.
@Injectable()
export class CalibrationOffsets {
  private loading: Promise<OffsetsBySensor> | null = null;

  constructor(private readonly store: CalibrationStore) {}

  async findOffsets(sensor: SensorAddress): Promise<MetricOffsets> {
    const offsetsBySensor = await this.load();
    return offsetsBySensor.get(buildSensorKey(sensor)) ?? NO_OFFSETS;
  }

  forget(): void {
    this.loading = null;
  }

  private load(): Promise<OffsetsBySensor> {
    if (this.loading) return this.loading;
    const loading = this.store
      .listCalibrations()
      .then(groupBySensor)
      .catch((error: unknown) => {
        if (this.loading === loading) this.loading = null;
        throw error;
      });
    this.loading = loading;
    return loading;
  }
}

function groupBySensor(
  calibrations: readonly SensorCalibration[],
): OffsetsBySensor {
  const offsetsBySensor = new Map<string, MetricOffsets>();
  for (const calibration of calibrations) {
    const key = buildSensorKey(calibration);
    offsetsBySensor.set(key, {
      ...offsetsBySensor.get(key),
      [calibration.metric]: calibration.offset,
    });
  }
  return offsetsBySensor;
}
