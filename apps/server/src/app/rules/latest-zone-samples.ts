import type { Repository } from 'typeorm';
import { NodeStatus } from '@tempestas/domain';
import type { SensorReadingEntity } from '../readings/models';
import type { NodeSample } from './climate-resolver';

interface LatestSampleRow {
  slug: string;
  sensorId: string;
  temperature: number;
  co2: number | null;
  observedAt: Date | string;
}

// Per sensor, not per node, so a frozen pipe cannot hide behind a warm probe on the same node.
export async function findLatestSamplesForZone(
  readings: Repository<SensorReadingEntity>,
  zoneId: string,
): Promise<NodeSample[]> {
  const rows = await readings
    .createQueryBuilder('reading')
    .innerJoin('reading.node', 'node')
    .select('node.slug', 'slug')
    .addSelect('reading.sensorId', 'sensorId')
    .addSelect('reading.temperature', 'temperature')
    .addSelect('reading.co2', 'co2')
    .addSelect('reading.createdAt', 'observedAt')
    .distinctOn(['reading.nodeId', 'reading.sensorId'])
    .where('node.zoneId = :zoneId', { zoneId })
    // Ingest already drops pending nodes; checked again on the path that can start a burner.
    .andWhere('node.status = :status', { status: NodeStatus.Admitted })
    .orderBy('reading.nodeId')
    .addOrderBy('reading.sensorId')
    .addOrderBy('reading.createdAt', 'DESC')
    .getRawMany<LatestSampleRow>();

  return rows.map(toNodeSample);
}

function toNodeSample(row: LatestSampleRow): NodeSample {
  return {
    nodeId: row.slug,
    sensorId: row.sensorId,
    temperatureC: Number(row.temperature),
    co2Ppm: row.co2 === null ? null : Number(row.co2),
    observedAt: new Date(row.observedAt),
  };
}
