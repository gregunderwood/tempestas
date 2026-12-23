import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  CalibrationChange,
  CalibrationMethod,
  MetricKey,
  NodeCapabilities,
  SensorCalibration,
} from '@tempestas/domain';
import type { TimedValue } from './calibration-proposal';

export interface KnownNode {
  id: string;
  slug: string;
  capabilities: NodeCapabilities;
}

export interface CalibrationWrite {
  node: KnownNode;
  sensorId: string;
  metric: MetricKey;
  /** Null clears the calibration. */
  newOffset: number | null;
  method: CalibrationMethod;
}

export interface TimeWindow {
  from: Date;
  to: Date;
}

// Rows stored before raw values were kept hold only the value the sensor said.
const RAW_VALUE_BY_METRIC: Readonly<Record<MetricKey, string>> = {
  temperature: 'COALESCE(raw_temperature, temperature)',
  humidity: 'COALESCE(raw_humidity, humidity)',
  co2: 'COALESCE(raw_co2, co2)',
};

const CALIBRATION_COLUMNS = `
  nodes.slug AS "nodeId",
  calibration.sensor_id AS "sensorId",
  calibration.metric AS "metric",
  calibration.additive_offset AS "offset",
  calibration.method AS "method",
  calibration.set_at AS "setAt"`;

interface CalibrationRow extends Omit<SensorCalibration, 'setAt'> {
  setAt: Date;
}

interface ChangeRow extends Omit<CalibrationChange, 'changedAt'> {
  changedAt: Date;
}

interface SampleRow {
  at: Date;
  value: number;
}

interface OffsetRow {
  offset: number;
}

@Injectable()
export class CalibrationStore {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  async listCalibrations(): Promise<SensorCalibration[]> {
    const rows: CalibrationRow[] = await this.source.query(
      `SELECT ${CALIBRATION_COLUMNS}
         FROM sensor_calibrations calibration
         JOIN nodes ON nodes.id = calibration.node_id
        ORDER BY nodes.slug, calibration.sensor_id, calibration.metric`,
    );
    return rows.map((row) => ({ ...row, setAt: row.setAt.toISOString() }));
  }

  async listChanges(limit: number): Promise<CalibrationChange[]> {
    const rows: ChangeRow[] = await this.source.query(
      `SELECT nodes.slug AS "nodeId",
              change.sensor_id AS "sensorId",
              change.metric AS "metric",
              change.old_offset AS "oldOffset",
              change.new_offset AS "newOffset",
              change.method AS "method",
              change.changed_at AS "changedAt"
         FROM sensor_calibration_changes change
         JOIN nodes ON nodes.id = change.node_id
        ORDER BY change.changed_at DESC, change.id
        LIMIT $1`,
      [limit],
    );
    return rows.map((row) => ({
      ...row,
      changedAt: row.changedAt.toISOString(),
    }));
  }

  async findNodeBySlug(slug: string): Promise<KnownNode | null> {
    return this.findNode('slug', slug);
  }

  async findNodeById(id: string): Promise<KnownNode | null> {
    return this.findNode('id', id);
  }

  async hasSensorReported(node: KnownNode, sensorId: string): Promise<boolean> {
    const rows: unknown[] = await this.source.query(
      `SELECT 1 FROM sensor_readings WHERE node_id = $1 AND sensor_id = $2 LIMIT 1`,
      [node.id, sensorId],
    );
    return rows.length > 0;
  }

  async readRawSamples(
    node: KnownNode,
    sensorId: string,
    metric: MetricKey,
    window: TimeWindow,
  ): Promise<TimedValue[]> {
    const rawValue = RAW_VALUE_BY_METRIC[metric];
    const rows: SampleRow[] = await this.source.query(
      `SELECT created_at AS "at", ${rawValue} AS "value"
         FROM sensor_readings
        WHERE node_id = $1 AND sensor_id = $2
          AND created_at >= $3 AND created_at <= $4
          AND ${rawValue} IS NOT NULL
        ORDER BY created_at`,
      [node.id, sensorId, window.from, window.to],
    );
    return rows.map((row) => ({ at: row.at, value: Number(row.value) }));
  }

  // One transaction, so a confirm of several sensors lands whole or not at all.
  async saveChanges(
    writes: readonly CalibrationWrite[],
    at: Date,
  ): Promise<CalibrationChange[]> {
    return this.source.transaction(async (manager) => {
      const changes: CalibrationChange[] = [];
      for (const write of writes) {
        const change = await saveChange(manager, write, at);
        if (change) changes.push(change);
      }
      return changes;
    });
  }

  private async findNode(
    column: 'id' | 'slug',
    value: string,
  ): Promise<KnownNode | null> {
    const rows: KnownNode[] = await this.source.query(
      `SELECT id, slug, capabilities FROM nodes WHERE ${column} = $1`,
      [value],
    );
    return rows[0] ?? null;
  }
}

// Null when the offset is already what the write asks for, including a clear of nothing, which writes nothing.
async function saveChange(
  manager: EntityManager,
  write: CalibrationWrite,
  at: Date,
): Promise<CalibrationChange | null> {
  const oldOffset = await lockCurrentOffset(manager, write);
  if (write.newOffset === oldOffset) return null;

  if (write.newOffset === null) {
    await manager.query(
      `DELETE FROM sensor_calibrations WHERE node_id = $1 AND sensor_id = $2 AND metric = $3`,
      [write.node.id, write.sensorId, write.metric],
    );
  } else {
    await manager.query(
      `INSERT INTO sensor_calibrations (node_id, sensor_id, metric, additive_offset, method, set_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (node_id, sensor_id, metric)
         DO UPDATE SET additive_offset = EXCLUDED.additive_offset, method = EXCLUDED.method, set_at = EXCLUDED.set_at`,
      [
        write.node.id,
        write.sensorId,
        write.metric,
        write.newOffset,
        write.method,
        at,
      ],
    );
  }
  await manager.query(
    `INSERT INTO sensor_calibration_changes (node_id, sensor_id, metric, old_offset, new_offset, method, changed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      write.node.id,
      write.sensorId,
      write.metric,
      oldOffset,
      write.newOffset,
      write.method,
      at,
    ],
  );
  return {
    nodeId: write.node.slug,
    sensorId: write.sensorId,
    metric: write.metric,
    oldOffset,
    newOffset: write.newOffset,
    method: write.method,
    changedAt: at.toISOString(),
  };
}

async function lockCurrentOffset(
  manager: EntityManager,
  write: CalibrationWrite,
): Promise<number | null> {
  const rows: OffsetRow[] = await manager.query(
    `SELECT additive_offset AS "offset" FROM sensor_calibrations
      WHERE node_id = $1 AND sensor_id = $2 AND metric = $3
      FOR UPDATE`,
    [write.node.id, write.sensorId, write.metric],
  );
  return rows[0]?.offset ?? null;
}
