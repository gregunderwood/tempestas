import { STALE_SENSOR_REASONS, type RulesCycle } from '@tempestas/domain';

/** Which zones and roles the rules are running on a stale policy, as one comparable string. */
export function describeStaleSensorHolds(cycle: RulesCycle | null): string {
  if (!cycle) return '';
  return cycle.evaluations
    .flatMap((evaluation) =>
      evaluation.decisions
        .filter((decision) => STALE_SENSOR_REASONS.includes(decision.reason))
        .map(
          (decision) =>
            `${evaluation.zoneId}:${decision.role}:${decision.desired}`,
        ),
    )
    .sort()
    .join(',');
}
