import type { Node, Zone } from '@tempestas/domain';

export type NodeZonePurpose = 'admit' | 'move';

export function labelZoneChoice(zone: Zone): string {
  return `${zone.displayName} (${zone.slug})`;
}

export function findZoneName(
  zones: readonly Zone[],
  zoneId: string | null,
): string | null {
  return zones.find((zone) => zone.id === zoneId)?.displayName ?? null;
}

// With one zone there is nothing to choose between, so it is taken; otherwise a person picks.
export function chooseStartingZoneId(
  node: Node,
  zones: readonly Zone[],
  purpose: NodeZonePurpose,
): string | null {
  if (purpose === 'move') return node.zoneId;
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
  const currentName = findZoneName(zones, node.zoneId);
  if (currentName === null) {
    return `Its readings will count for ${chosenName}'s rules from their next run.`;
  }
  return `Its readings stop counting for ${currentName}'s rules and count for ${chosenName}'s from their next run.`;
}
