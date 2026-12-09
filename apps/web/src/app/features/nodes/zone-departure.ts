import {
  NodeStatus,
  type DeviceRole,
  type Node,
  type SensorSource,
  type Zone,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { labelRole } from '../zones/zone-words';
import { joinNames } from './node-configuration-view';

const NODE_SOURCE_PREFIX = 'node:';
const SENSOR_SOURCE_PREFIX = 'sensor:';

// The engine reads the newest reading of every admitted node in the zone, however old, so only a node that never reported is no sensor.
export function findRolesLeftWithNoSensor(
  movingNode: Node,
  nodes: readonly Node[],
  zoneLeft: Zone,
): DeviceRole[] {
  if (!canFeedRules(movingNode)) return [];
  const stayingFeeders = nodes.filter(
    (node) =>
      node.id !== movingNode.id &&
      node.zoneId === zoneLeft.id &&
      canFeedRules(node),
  );
  return zoneLeft.rulesConfig.enabledRoles.filter((role) => {
    const source = resolveRoleSource(zoneLeft.rulesConfig, role);
    const isFedByMovingNode = isReadFrom(source, movingNode);
    const isFedByAStayingNode = stayingFeeders.some((node) =>
      isReadFrom(source, node),
    );
    return isFedByMovingNode && !isFedByAStayingNode;
  });
}

export function describeRolesLeftWithNoSensor(
  zoneName: string,
  roles: readonly DeviceRole[],
): string {
  const names = joinNames(roles.map(labelRole));
  const isOneRole = roles.length === 1;
  const holding = isOneRole
    ? 'It will hold whatever state it is in, and its'
    : 'They will hold whatever state they are in, and their';
  return `${zoneName}'s ${names} will be left with no sensor. ${holding} "If its sensors go quiet" setting will not apply.`;
}

export function labelSensorLossAcceptance(
  roles: readonly DeviceRole[],
): string {
  return `Leave ${joinNames(roles.map(labelRole))} with no sensor`;
}

export function describeRelaysStaying(node: Node): string | null {
  if (node.deviceCount === 0) return null;
  return 'Its relays do not move with it: each stays in the zone it is in now.';
}

function canFeedRules(node: Node): boolean {
  return node.status === NodeStatus.Admitted && node.latestReadingAt !== null;
}

function resolveRoleSource(
  config: ZoneRulesConfig,
  role: DeviceRole,
): SensorSource {
  return (
    config.rules[role]?.sensor?.source ?? config.sensorPolicy.default.source
  );
}

function isReadFrom(source: SensorSource, node: Node): boolean {
  if (source.startsWith(NODE_SOURCE_PREFIX)) {
    return source.slice(NODE_SOURCE_PREFIX.length) === node.slug;
  }
  if (source.startsWith(SENSOR_SOURCE_PREFIX)) {
    return source
      .slice(SENSOR_SOURCE_PREFIX.length)
      .startsWith(`${node.slug}/`);
  }
  return true;
}
