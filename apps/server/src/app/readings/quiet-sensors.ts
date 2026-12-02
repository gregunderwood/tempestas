import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  NodeStatus,
  buildSensorKey,
  type QuietSensor,
} from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { NodeEntity } from '../nodes/models';
import { SensorReadingEntity } from './models';
import { rememberSensorsSince } from './sensor-memory';

// "Up" is not the question: no fresh readings is a greenhouse running open-loop.
export const READINGS_STALE_AFTER_SECONDS = 120;

interface LastReading {
  nodeId: string;
  sensorId: string;
  lastReadingAt: Date;
}

interface LatestRefusal {
  reason: string;
  refusedAt: Date;
}

interface LatestReadingRow {
  slug: string;
  sensorId: string;
  latest: Date | string;
}

// Kept from ingest rather than queried, so the ten-second rules tick does not scan a day of readings.
@Injectable()
export class QuietSensors {
  private readonly lastReadings = new Map<string, LastReading>();
  private readonly lastRefusals = new Map<string, LatestRefusal>();
  private seeding: Promise<void> | null = null;

  constructor(
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    @InjectRepository(NodeEntity)
    private readonly nodes: Repository<NodeEntity>,
  ) {}

  noteReading(nodeId: string, sensorId: string, createdAt: Date): void {
    const key = buildSensorKey({ nodeId, sensorId });
    const known = this.lastReadings.get(key);
    if (known && known.lastReadingAt >= createdAt) return;
    this.lastReadings.set(key, { nodeId, sensorId, lastReadingAt: createdAt });
  }

  noteRefusal(
    nodeId: string,
    sensorId: string,
    reason: string,
    refusedAt: Date,
  ): void {
    const key = buildSensorKey({ nodeId, sensorId });
    const known = this.lastRefusals.get(key);
    if (known && known.refusedAt >= refusedAt) return;
    this.lastRefusals.set(key, { reason, refusedAt });
  }

  // A probe dying beside a working one is invisible elsewhere: `min` simply carries on without it.
  async find(now: Date): Promise<QuietSensor[]> {
    await this.seedOnce(now);
    const admittedNodeIds = await this.findAdmittedNodeIds();
    const rememberedSince = rememberSensorsSince(now);
    return [...this.lastReadings.values()]
      .filter((reading) => admittedNodeIds.has(reading.nodeId))
      .filter((reading) => reading.lastReadingAt > rememberedSince)
      .filter((reading) => isQuiet(reading.lastReadingAt, now))
      .map((reading) => this.describeQuietSensor(reading, now))
      .sort(
        (first, second) =>
          first.nodeId.localeCompare(second.nodeId) ||
          first.sensorId.localeCompare(second.sensorId),
      );
  }

  private describeQuietSensor(reading: LastReading, now: Date): QuietSensor {
    const quietSensor: QuietSensor = {
      nodeId: reading.nodeId,
      sensorId: reading.sensorId,
      lastReadingAt: reading.lastReadingAt.toISOString(),
    };
    const refusal = this.lastRefusals.get(buildSensorKey(reading));
    if (!refusal || !isStillRefusing(refusal, reading, now)) {
      return quietSensor;
    }
    return { ...quietSensor, reason: refusal.reason };
  }

  private seedOnce(now: Date): Promise<void> {
    this.seeding ??= this.seedFromDatabase(now).catch((error: unknown) => {
      this.seeding = null;
      throw error;
    });
    return this.seeding;
  }

  private async seedFromDatabase(now: Date): Promise<void> {
    const rows = await this.readings
      .createQueryBuilder('reading')
      .innerJoin('reading.node', 'node')
      .select('node.slug', 'slug')
      .addSelect('reading.sensorId', 'sensorId')
      .addSelect('MAX(reading.createdAt)', 'latest')
      .where('reading.createdAt > :since', { since: rememberSensorsSince(now) })
      .groupBy('node.slug')
      .addGroupBy('reading.sensorId')
      .getRawMany<LatestReadingRow>();
    for (const row of rows) {
      this.noteReading(row.slug, row.sensorId, new Date(row.latest));
    }
  }

  private async findAdmittedNodeIds(): Promise<Set<string>> {
    const admitted = await this.nodes.find({
      select: { slug: true },
      where: { status: NodeStatus.Admitted },
    });
    return new Set(admitted.map((node) => node.slug));
  }
}

export function secondsSince(instant: Date, now: Date): number {
  return Math.max(
    0,
    Math.round((now.getTime() - instant.getTime()) / MILLISECONDS_PER_SECOND),
  );
}

// A refusal as old as the quiet limit is history: a node gone offline has stopped saying why.
function isStillRefusing(
  refusal: LatestRefusal,
  reading: LastReading,
  now: Date,
): boolean {
  return (
    refusal.refusedAt > reading.lastReadingAt &&
    !isQuiet(refusal.refusedAt, now)
  );
}

function isQuiet(lastReadingAt: Date, now: Date): boolean {
  return secondsSince(lastReadingAt, now) > READINGS_STALE_AFTER_SECONDS;
}
