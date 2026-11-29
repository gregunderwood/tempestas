import {
  STALE_SENSOR_REASONS,
  type DeviceRole,
  type RuleDecision,
  type StalePolicy,
} from '@tempestas/domain';

export interface StaleSensorHold {
  role: DeviceRole;
  policy: StalePolicy;
}

export interface OpenStaleSensorPeriod extends StaleSensorHold {
  id: string;
}

export interface StaleSensorPeriodChanges {
  toClose: OpenStaleSensorPeriod[];
  toOpen: StaleSensorHold[];
}

/** The roles this evaluation ran on their stale policy, and which policy that was. */
export function findStaleSensorHolds(
  decisions: readonly RuleDecision[],
): StaleSensorHold[] {
  return decisions.filter(isStaleSensorDecision).map((decision) => ({
    role: decision.role,
    policy: readAppliedPolicy(decision),
  }));
}

// A policy edited mid-outage closes the period and opens another, so each row has one policy.
export function planStaleSensorPeriodChanges(
  openPeriods: readonly OpenStaleSensorPeriod[],
  holds: readonly StaleSensorHold[],
): StaleSensorPeriodChanges {
  return {
    toClose: openPeriods.filter(
      (period) => !holds.some((hold) => isSameHold(hold, period)),
    ),
    toOpen: holds.filter(
      (hold) => !openPeriods.some((period) => isSameHold(hold, period)),
    ),
  };
}

export function hasStaleSensorPeriodChanges(
  changes: StaleSensorPeriodChanges,
): boolean {
  return changes.toClose.length > 0 || changes.toOpen.length > 0;
}

function isStaleSensorDecision(decision: RuleDecision): boolean {
  return STALE_SENSOR_REASONS.includes(decision.reason);
}

function readAppliedPolicy(decision: RuleDecision): StalePolicy {
  return decision.desired === 'noop' ? 'hold' : decision.desired;
}

function isSameHold(first: StaleSensorHold, second: StaleSensorHold): boolean {
  return first.role === second.role && first.policy === second.policy;
}
