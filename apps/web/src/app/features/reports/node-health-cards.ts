import type {
  NodeHealth,
  NodeHealthReport,
  ZoneStaleSensorPeriods,
} from '@tempestas/domain';

export type NodeHealthCard =
  | { kind: 'zone'; zone: ZoneStaleSensorPeriods }
  | { kind: 'node'; node: NodeHealth };

export function listNodeHealthCards(
  report: NodeHealthReport | null,
): NodeHealthCard[] {
  if (report === null) return [];
  return [
    ...report.zones.map((zone): NodeHealthCard => ({ kind: 'zone', zone })),
    ...report.nodes.map((node): NodeHealthCard => ({ kind: 'node', node })),
  ];
}

export function identifyNodeHealthCard(card: NodeHealthCard): string {
  return card.kind === 'zone'
    ? `zone:${card.zone.zoneId}`
    : `node:${card.node.nodeId}`;
}
