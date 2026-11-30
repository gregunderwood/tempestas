import type { PeriodKind } from '@tempestas/domain';
import { resolveSegments } from '../readings/daylight-segments';
import type { Daylight } from '../readings/zone-daylight';

export interface PeriodWindow {
  from: Date;
  to: Date;
  inProgress: boolean;
}

export type NightWindow = PeriodWindow;

export interface ReportPeriod extends PeriodWindow {
  kind: PeriodKind;
}

const PERIODS_PER_DAY = 2;

/** Newest first. Empty for a zero-length daylight window, which has no nights to speak of. */
export function listRecentNights(
  now: Date,
  daylight: Daylight,
  count: number,
): NightWindow[] {
  return listRecentPeriodsOfKind(now, daylight, count, 'night');
}

/** Newest first, today included while it runs. Empty for a zero-length daylight window. */
export function listRecentDaylightPeriods(
  now: Date,
  daylight: Daylight,
  count: number,
): PeriodWindow[] {
  return listRecentPeriodsOfKind(now, daylight, count, 'day');
}

// One extra period, so the count is reached whichever kind is running now.
function listRecentPeriodsOfKind(
  now: Date,
  daylight: Daylight,
  count: number,
  kind: PeriodKind,
): PeriodWindow[] {
  return listRecentPeriods(now, daylight, count * PERIODS_PER_DAY + 1)
    .filter((period) => period.kind === kind)
    .slice(0, count)
    .map(({ from, to, inProgress }) => ({ from, to, inProgress }));
}

/** Daylight and night periods over the last `days` days, newest first, starting with the running one. */
export function listRecentDayAndNightPeriods(
  now: Date,
  daylight: Daylight,
  days: number,
): ReportPeriod[] {
  return listRecentPeriods(now, daylight, days * PERIODS_PER_DAY);
}

function listRecentPeriods(
  now: Date,
  daylight: Daylight,
  count: number,
): ReportPeriod[] {
  const segments =
    resolveSegments(
      now,
      daylight.startTime,
      daylight.endTime,
      daylight.timezone,
      count,
    ) ?? [];
  const runningIndex = segments.length - 1;
  return segments
    .map((segment, index) => ({
      kind: segment.kind,
      from: segment.from,
      to: segment.to,
      inProgress: index === runningIndex,
    }))
    .reverse();
}

export function findEarliestStart(
  periods: readonly PeriodWindow[],
  now: Date,
): Date {
  const starts = periods.map((period) => period.from.getTime());
  return new Date(Math.min(now.getTime(), ...starts));
}
