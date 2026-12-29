import { HttpErrorResponse } from '@angular/common/http';
import {
  ApiErrorCode,
  buildSensorKey,
  type ApiError,
  type RolesLeftWithNoSensorRefusal,
  NodeStatus,
  type Device,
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

export interface InstallationMembers {
  nodes: readonly Node[];
  devices: readonly Device[];
}

// The engine reads every admitted node's newest reading however old, and the web's copy lags, so the moving node counts unseen and a staying node only once seen.
export function findRolesLeftWithNoSensor(
  movingNode: Node,
  zoneLeft: Zone,
  members: InstallationMembers,
): DeviceRole[] {
  if (!isAdmitted(movingNode)) return [];
  const stayingFeeders = members.nodes.filter(
    (node) =>
      node.id !== movingNode.id &&
      node.zoneId === zoneLeft.id &&
      isAdmitted(node) &&
      hasReported(node),
  );
  const drivenRoles = zoneLeft.rulesConfig.enabledRoles.filter((role) =>
    isDrivenInZone(role, zoneLeft, members.devices),
  );
  return drivenRoles.filter((role) => {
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
  const following = isOneRole
    ? 'It will do what its'
    : 'They will each do what their';
  return `${zoneName}'s ${names} will be left with no sensor. ${following} "If its sensors go quiet" setting says, and the banner will stay up until the zone has a sensor again.`;
}

export function labelSensorLossAcceptance(
  roles: readonly DeviceRole[],
): string {
  return `Leave ${joinNames(roles.map(labelRole))} with no sensor`;
}

export function readRolesLeftWithNoSensorRefusal(
  error: unknown,
): RolesLeftWithNoSensorRefusal | null {
  if (!(error instanceof HttpErrorResponse)) return null;
  const body = error.error as Partial<ApiError> | null;
  if (body?.code !== ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor) {
    return null;
  }
  return (body.details as unknown as RolesLeftWithNoSensorRefusal) ?? null;
}

export function describeRelaysStaying(node: Node): string | null {
  if (node.deviceCount === 0) return null;
  return 'Its relays do not move with it: each stays in the zone it is in now.';
}

function isDrivenInZone(
  role: DeviceRole,
  zone: Zone,
  devices: readonly Device[],
): boolean {
  return devices.some(
    (device) =>
      device.zoneId === zone.id && device.role === role && device.rulesEnabled,
  );
}

export function canLeaveRolesWithNoSensor(node: Node): boolean {
  return isAdmitted(node) && node.zoneId !== null;
}

function isAdmitted(node: Node): boolean {
  return node.status === NodeStatus.Admitted;
}

function hasReported(node: Node): boolean {
  return node.latestReadingAt !== null;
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
    const sensorKey = source.slice(SENSOR_SOURCE_PREFIX.length);
    return sensorKey.startsWith(buildSensorKeyPrefix(node));
  }
  return true;
}

function buildSensorKeyPrefix(node: Node): string {
  return buildSensorKey({ nodeId: node.slug, sensorId: '' });
}
