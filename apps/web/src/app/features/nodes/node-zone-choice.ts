import { NodeStatus, type Node, type Zone } from '@tempestas/domain';

export type NodeZonePurpose = 'admit' | 'move';

const DROPPED_READINGS: Record<NodeStatus, string | null> = {
  [NodeStatus.Pending]:
    "its readings are dropped until it is admitted, so they count for no zone's rules.",
  [NodeStatus.Disabled]:
    "its readings are dropped while it is disabled, so they count for no zone's rules.",
  [NodeStatus.Admitted]: null,
};

const UNRECORDED_ON_FOLLOWER = 'this controller does not record its readings.';

export function labelZoneChoice(zone: Zone): string {
  return `${zone.displayName} (${zone.slug})`;
}

export function findZoneName(
  zones: readonly Zone[],
  zoneId: string | null,
): string | null {
  return zones.find((zone) => zone.id === zoneId)?.displayName ?? null;
}

// With one zone there is nothing to choose between, so a node in none takes it; otherwise a person picks.
export function chooseStartingZoneId(
  node: Node,
  zones: readonly Zone[],
  purpose: NodeZonePurpose,
): string | null {
  if (purpose === 'move' || node.zoneId !== null) return node.zoneId;
  return zones.length === 1 ? zones[0].id : null;
}

// A rule reads the sensors of its own zone's nodes, so moving a node moves its readings too.
export function describeZoneMove(
  node: Node,
  zones: readonly Zone[],
  chosenZoneId: string | null,
): string | null {
  if (chosenZoneId === null || chosenZoneId === node.zoneId) return null;
  const chosenName = findZoneName(zones, chosenZoneId);
  if (node.status === NodeStatus.Pending) {
    return `Its readings will count for ${chosenName}'s rules once it is admitted.`;
  }
  if (node.status === NodeStatus.Disabled) {
    return `Its readings are dropped while it is disabled; if it is admitted again they will count for ${chosenName}'s rules.`;
  }
  const currentName = findZoneName(zones, node.zoneId);
  if (currentName === null) {
    return `Its readings will count for ${chosenName}'s rules from their next run.`;
  }
  return `Its readings stop counting for ${currentName}'s rules and count for ${chosenName}'s from their next run.`;
}

export function describeReadingsUse(node: Node, isFollower: boolean): string {
  if (isFollower && node.status !== NodeStatus.Admitted) {
    return UNRECORDED_ON_FOLLOWER;
  }
  const dropped = DROPPED_READINGS[node.status];
  if (dropped !== null) return dropped;
  return node.zoneId === null
    ? "its readings count for no zone's rules."
    : "its readings count for that zone's rules.";
}
