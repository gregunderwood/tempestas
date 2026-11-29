import type {
  StalePolicy,
  StaleSensorPeriod,
  ZoneStaleSensorPeriods,
} from '@tempestas/domain';
import { buildZoneFormatter } from '../../shared/zone-formatter';
import { labelRole } from '../zones/zone-words';
import { EVENT_TIME_FORMAT } from './node-health-rows';

export interface StaleSensorPeriodRow {
  startedAt: string;
  isOngoing: boolean;
  from: string;
  to: string;
  what: string;
}

const STILL_STALE = 'Still stale';

const POLICY_OUTCOMES: Record<StalePolicy, string> = {
  hold: 'held its last state',
  on: 'turned on',
  off: 'turned off',
};

/** One row per period, newest first, in the zone's timezone. */
export function buildStaleSensorPeriodRows(
  zone: ZoneStaleSensorPeriods,
): StaleSensorPeriodRow[] {
  const formatWhen = buildZoneFormatter(zone.timezone, EVENT_TIME_FORMAT);
  return zone.periods.map((period) => ({
    startedAt: period.startedAt,
    isOngoing: period.endedAt === null,
    from: formatWhen(Date.parse(period.startedAt)),
    to:
      period.endedAt === null
        ? STILL_STALE
        : formatWhen(Date.parse(period.endedAt)),
    what: describePolicyApplied(period),
  }));
}

export function describeStaleSensorPeriodCount(
  zone: ZoneStaleSensorPeriods,
  days: number,
): string {
  const count = zone.periods.length;
  if (count === 0) return `No stale sensors in the last ${days} days.`;
  const periodWord = count === 1 ? 'period' : 'periods';
  return `${count} stale-sensor ${periodWord} in the last ${days} days.`;
}

function describePolicyApplied(period: StaleSensorPeriod): string {
  return `${labelRole(period.role)} ${POLICY_OUTCOMES[period.policy]}`;
}
