import {
  NO_SENSOR_REASONS,
  STALE_SENSOR_REASONS,
  type DecisionOutcome,
  type DeviceRole,
  type RulesEvaluation,
  type StaleCause,
} from '@tempestas/domain';

// The union across zones: a quiet sensor anywhere is worth surfacing everywhere.
export function collectStaleRoles(
  evaluations: readonly RulesEvaluation[],
): DeviceRole[] {
  return [
    ...new Set(evaluations.flatMap((evaluation) => evaluation.staleRoles)),
  ];
}

export function collectRolesWithNoSensor(
  evaluations: readonly RulesEvaluation[],
): DeviceRole[] {
  return [
    ...new Set(
      evaluations.flatMap((evaluation) => evaluation.rolesWithNoSensor),
    ),
  ];
}

export function readStaleCause(decision: DecisionOutcome): StaleCause {
  return NO_SENSOR_REASONS.includes(decision.reason)
    ? 'no-sensor'
    : 'sensors-quiet';
}

export function isOnStalePolicy(decision: DecisionOutcome): boolean {
  return STALE_SENSOR_REASONS.includes(decision.reason);
}
