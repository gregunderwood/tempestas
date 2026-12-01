import type { Repository } from 'typeorm';
import type { SensorReadingEntity } from '../readings/models';
import type { NodeEntity } from './models';
import { isNodeOnline } from './node-registry';

// The page's own `online`, so a node it shows as offline is never sent a command.
export async function isNodeOnlineNow(
  node: NodeEntity,
  readings: Repository<SensorReadingEntity>,
  now: Date,
): Promise<boolean> {
  const latestReading = await readings.findOne({
    where: { nodeId: node.id },
    order: { createdAt: 'DESC' },
  });
  return isNodeOnline(
    {
      online: node.online,
      lastSeenAt: node.lastSeenAt,
      latestReadingAt: latestReading?.createdAt ?? null,
    },
    now,
  );
}
