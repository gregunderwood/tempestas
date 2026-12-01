import {
  STALE_SENSOR_REASONS,
  type DecisionOutcome,
  type DeviceRole,
  type RulesEvaluation,
} from '@tempestas/domain';

// The union across zones: a quiet sensor anywhere is worth surfacing everywhere.
export function collectStaleRoles(
  evaluations: readonly RulesEvaluation[],
): DeviceRole[] {
  return [
    ...new Set(evaluations.flatMap((evaluation) => evaluation.staleRoles)),
  ];
}

export function isOnStalePolicy(decision: DecisionOutcome): boolean {
  return STALE_SENSOR_REASONS.includes(decision.reason);
}
