import {
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { catchError, map, of, type Observable } from 'rxjs';
import {
  ReadingOrder,
  buildSensorKey,
  type DayNightStats,
  type Reading,
  type SegmentStats,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { IN_BACKGROUND } from '../../core/background-request';
import { LONGEST_TIMEOUT_MILLISECONDS } from '../../shared/time';

export const PERIOD_START_RETRY_MILLISECONDS = 60_000;

export interface PeriodStart {
  kind: SegmentStats['kind'];
  readingsBySensor: ReadonlyMap<string, Reading>;
  endsAt: string | null;
}

export interface CurrentPeriod {
  kind: SegmentStats['kind'];
  from: string;
  endsAt: string | null;
}

export interface PeriodLookup {
  stats: DayNightStats;
  period: CurrentPeriod | null;
}

export interface SensorBaseline {
  periodFrom: string;
  reading: Reading | null;
  failedAt: number | null;
}

export function injectPeriodStarts(
  liveReadings: Signal<readonly Reading[]>,
): Signal<ReadonlyMap<string, PeriodStart>> {
  const requests = new PeriodStartRequests(
    inject(ApiService),
    inject(DestroyRef),
  );
  effect(() => {
    const nodeIds = liveReadings().map((reading) => reading.nodeId);
    untracked(() => requests.loadPeriodsOfNewNodes(nodeIds));
  });
  effect(() => {
    const due = requests.findDueBaselines(liveReadings());
    untracked(() => requests.loadBaselines(due));
  });
  return requests.periodStarts;
}

type Timer = ReturnType<typeof setTimeout>;

interface DueBaseline {
  liveReading: Reading;
  period: CurrentPeriod;
}

class PeriodStartRequests {
  private readonly periods = signal<ReadonlyMap<string, CurrentPeriod>>(
    new Map(),
  );
  private readonly baselines = signal<ReadonlyMap<string, SensorBaseline>>(
    new Map(),
  );
  private readonly retryCount = signal(0);
  private readonly retryTimers = new Set<Timer>();
  private readonly periodTimers = new Map<string, Timer>();
  private readonly requestedNodeIds = new Set<string>();
  readonly periodStarts = computed(() =>
    buildPeriodStarts(this.periods(), this.baselines()),
  );

  constructor(
    private readonly api: ApiService,
    private readonly destroyRef: DestroyRef,
  ) {
    destroyRef.onDestroy(() => {
      this.retryTimers.forEach(clearTimeout);
      this.periodTimers.forEach(clearTimeout);
    });
  }

  loadPeriodsOfNewNodes(nodeIds: readonly string[]): void {
    for (const nodeId of new Set(nodeIds)) {
      if (this.requestedNodeIds.has(nodeId)) continue;
      this.requestedNodeIds.add(nodeId);
      this.loadPeriod(nodeId);
    }
  }

  findDueBaselines(liveReadings: readonly Reading[]): DueBaseline[] {
    this.trackRetries();
    const periods = this.periods();
    const baselines = this.baselines();
    const now = Date.now();
    return liveReadings.flatMap((liveReading) => {
      const period = periods.get(liveReading.nodeId);
      const isDue = isBaselineDue(liveReading, period, baselines, now);
      return period && isDue ? [{ liveReading, period }] : [];
    });
  }

  loadBaselines(due: readonly DueBaseline[]): void {
    due.forEach(({ liveReading, period }) =>
      this.loadBaseline(liveReading, period),
    );
  }

  private trackRetries(): void {
    this.retryCount();
  }

  private loadPeriod(nodeId: string): void {
    lookUpCurrentPeriod(this.api, nodeId).subscribe((lookup) => {
      if (this.destroyRef.destroyed) return;
      const now = Date.now();
      this.periods.update((current) =>
        replaceCurrentPeriod(current, nodeId, lookup, now),
      );
      this.schedulePeriodLoad(nodeId, chooseNextPeriodLoadDelay(lookup, now));
    });
  }

  private schedulePeriodLoad(nodeId: string, delay: number | null): void {
    clearTimeout(this.periodTimers.get(nodeId));
    const isSchedulable =
      delay !== null && delay <= LONGEST_TIMEOUT_MILLISECONDS;
    if (!isSchedulable || this.destroyRef.destroyed) return;
    this.periodTimers.set(
      nodeId,
      setTimeout(() => this.loadPeriod(nodeId), delay),
    );
  }

  private loadBaseline(liveReading: Reading, period: CurrentPeriod): void {
    const key = buildSensorKey(liveReading);
    this.recordBaseline(key, {
      periodFrom: period.from,
      reading: null,
      failedAt: null,
    });
    fetchFirstReading(this.api, liveReading, period).subscribe(
      (firstReading) => {
        if (this.destroyRef.destroyed) return;
        if (!firstReading) this.scheduleRetry();
        this.recordBaseline(key, {
          periodFrom: period.from,
          reading: firstReading,
          failedAt: firstReading ? null : Date.now(),
        });
      },
    );
  }

  private recordBaseline(key: string, baseline: SensorBaseline): void {
    this.baselines.update((current) => new Map(current).set(key, baseline));
  }

  private scheduleRetry(): void {
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      this.retryCount.update((count) => count + 1);
    }, PERIOD_START_RETRY_MILLISECONDS);
    this.retryTimers.add(timer);
  }
}

// Only once the sensor has spoken this period, so a dead probe is never asked about.
export function isBaselineDue(
  liveReading: Reading,
  period: CurrentPeriod | undefined,
  baselines: ReadonlyMap<string, SensorBaseline>,
  now: number,
): boolean {
  if (!period) return false;
  const hasSpokenThisPeriod =
    Date.parse(liveReading.createdAt) >= Date.parse(period.from);
  if (!hasSpokenThisPeriod) return false;
  const baseline = baselines.get(buildSensorKey(liveReading));
  if (!baseline || baseline.periodFrom !== period.from) return true;
  if (baseline.reading || baseline.failedAt === null) return false;
  return now - baseline.failedAt >= PERIOD_START_RETRY_MILLISECONDS;
}

export function buildPeriodStarts(
  periods: ReadonlyMap<string, CurrentPeriod>,
  baselines: ReadonlyMap<string, SensorBaseline>,
): ReadonlyMap<string, PeriodStart> {
  const starts = new Map<string, PeriodStart>();
  for (const [nodeId, period] of periods) {
    const readingsBySensor = new Map<string, Reading>();
    for (const { periodFrom, reading } of baselines.values()) {
      const isThisPeriodsBaseline =
        reading?.nodeId === nodeId && periodFrom === period.from;
      if (reading && isThisPeriodsBaseline) {
        readingsBySensor.set(reading.sensorId, reading);
      }
    }
    starts.set(nodeId, {
      kind: period.kind,
      readingsBySensor,
      endsAt: period.endsAt,
    });
  }
  return starts;
}

// A failed lookup keeps the period it had, but never past that period's end.
export function replaceCurrentPeriod(
  periods: ReadonlyMap<string, CurrentPeriod>,
  nodeId: string,
  lookup: PeriodLookup | null,
  now: number,
): ReadonlyMap<string, CurrentPeriod> {
  const replacement = chooseReplacement(periods.get(nodeId), lookup, now);
  const updated = new Map(periods);
  if (replacement) {
    updated.set(nodeId, replacement);
  } else {
    updated.delete(nodeId);
  }
  return updated;
}

function chooseReplacement(
  current: CurrentPeriod | undefined,
  lookup: PeriodLookup | null,
  now: number,
): CurrentPeriod | null {
  if (lookup) return lookup.period;
  if (!current) return null;
  const hasPeriodEnded =
    current.endsAt !== null && Date.parse(current.endsAt) <= now;
  return hasPeriodEnded ? null : current;
}

// Retry soon after a failure, otherwise wait for the period to end; never faster than a retry.
export function chooseNextPeriodLoadDelay(
  lookup: PeriodLookup | null,
  now: number,
): number | null {
  if (!lookup) return PERIOD_START_RETRY_MILLISECONDS;
  const nextBoundary = lookup.stats.nextBoundary;
  if (nextBoundary === null) return null;
  return Math.max(
    Date.parse(nextBoundary) - now,
    PERIOD_START_RETRY_MILLISECONDS,
  );
}

function lookUpCurrentPeriod(
  api: ApiService,
  nodeId: string,
): Observable<PeriodLookup | null> {
  return api.fetchDayNightStats({ nodeId }, IN_BACKGROUND).pipe(
    map((stats) => ({ stats, period: findCurrentPeriod(stats) })),
    catchError(() => of(null)),
  );
}

function findCurrentPeriod(stats: DayNightStats): CurrentPeriod | null {
  const period = stats.periods.find((segment) => segment.inProgress);
  if (!period) return null;
  return { kind: period.kind, from: period.from, endsAt: stats.nextBoundary };
}

function fetchFirstReading(
  api: ApiService,
  liveReading: Reading,
  period: CurrentPeriod,
): Observable<Reading | null> {
  const query = {
    nodeId: liveReading.nodeId,
    sensorId: liveReading.sensorId,
    from: period.from,
    order: ReadingOrder.OldestFirst,
    limit: 1,
  };
  return api.fetchReadings(query, IN_BACKGROUND).pipe(
    map((readings) => findOldest(readings, liveReading.sensorId)),
    catchError(() => of(null)),
  );
}

function findOldest(
  readings: readonly Reading[],
  sensorId: string,
): Reading | null {
  let oldest: Reading | null = null;
  for (const reading of readings) {
    const isOlder = !oldest || reading.createdAt < oldest.createdAt;
    if (reading.sensorId === sensorId && isOlder) oldest = reading;
  }
  return oldest;
}
