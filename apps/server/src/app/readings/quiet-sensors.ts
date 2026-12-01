import type { Repository } from 'typeorm';
import { NodeStatus, type QuietSensor } from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import type { SensorReadingEntity } from './models';
import { rememberSensorsSince } from './sensor-memory';

// "Up" is not the question: no fresh readings is a greenhouse running open-loop.
export const READINGS_STALE_AFTER_SECONDS = 120;

interface LatestReadingRow {
  slug: string;
  sensorId: string;
  latest: Date | string;
}

// A probe dying beside a working one is invisible elsewhere: `min` simply carries on without it.
export async function findQuietSensors(
  readings: Repository<SensorReadingEntity>,
  now: Date,
): Promise<QuietSensor[]> {
  const rows = await readings
    .createQueryBuilder('reading')
    .innerJoin('reading.node', 'node')
    .select('node.slug', 'slug')
    .addSelect('reading.sensorId', 'sensorId')
    .addSelect('MAX(reading.createdAt)', 'latest')
    .where('reading.createdAt > :since', { since: rememberSensorsSince(now) })
    .andWhere('node.status = :status', { status: NodeStatus.Admitted })
    .groupBy('node.slug')
    .addGroupBy('reading.sensorId')
    .getRawMany<LatestReadingRow>();

  return rows
    .filter((row) => isQuiet(new Date(row.latest), now))
    .map((row) => ({
      nodeId: row.slug,
      sensorId: row.sensorId,
      lastReadingAt: new Date(row.latest).toISOString(),
    }))
    .sort(
      (first, second) =>
        first.nodeId.localeCompare(second.nodeId) ||
        first.sensorId.localeCompare(second.sensorId),
    );
}

export function secondsSince(instant: Date, now: Date): number {
  return Math.max(
    0,
    Math.round((now.getTime() - instant.getTime()) / MILLISECONDS_PER_SECOND),
  );
}

function isQuiet(latest: Date, now: Date): boolean {
  return secondsSince(latest, now) > READINGS_STALE_AFTER_SECONDS;
}
