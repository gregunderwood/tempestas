import { TestBed } from '@angular/core/testing';
import {
  EnvironmentInjector,
  createEnvironmentInjector,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { NEVER, Observable, Subject, of, throwError } from 'rxjs';
import type { DayNightStats, Reading, ReadingsQuery } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  LONGEST_TIMEOUT_MILLISECONDS,
  MILLISECONDS_PER_MINUTE,
} from '../../shared/time';
import {
  PERIOD_START_RETRY_MILLISECONDS,
  buildPeriodStarts,
  chooseNextPeriodLoadDelay,
  injectPeriodStarts,
  isBaselineDue,
  replaceCurrentPeriod,
  type CurrentPeriod,
  type PeriodLookup,
  type PeriodStart,
  type SensorBaseline,
} from './period-start';

const NOW = Date.parse('2026-11-20T21:00:00.000Z');

function minutesFromNow(minutes: number): string {
  return new Date(NOW + minutes * MILLISECONDS_PER_MINUTE).toISOString();
}

function period(from: string, endsAt: string | null): CurrentPeriod {
  return { kind: 'night', from, endsAt };
}

function lookup(
  current: CurrentPeriod | null,
  nextBoundary: string | null,
): PeriodLookup {
  return { stats: { nextBoundary } as DayNightStats, period: current };
}

function pipesReading(createdAt: string): Reading {
  return { nodeId: 'patji', sensorId: 'pipes', createdAt } as Reading;
}

function baselineOf(
  periodFrom: string,
  reading: Reading | null,
  failedAt: number | null = null,
): ReadonlyMap<string, SensorBaseline> {
  return new Map([['patji/pipes', { periodFrom, reading, failedAt }]]);
}

const NIGHT = period(minutesFromNow(-60), minutesFromNow(600));

describe('replaceCurrentPeriod', () => {
  it('takes the new period when the lookup succeeds', () => {
    const fresh = period(minutesFromNow(-1), minutesFromNow(600));
    const periods = replaceCurrentPeriod(
      new Map([['patji', period(minutesFromNow(-700), minutesFromNow(-1))]]),
      'patji',
      lookup(fresh, minutesFromNow(600)),
      NOW,
    );
    expect(periods.get('patji')).toBe(fresh);
  });

  it('keeps the period through a failed lookup while it runs', () => {
    const periods = replaceCurrentPeriod(
      new Map([['patji', NIGHT]]),
      'patji',
      null,
      NOW,
    );
    expect(periods.get('patji')).toBe(NIGHT);
  });

  // Otherwise a failed request at dawn leaves "since night fell" on screen measured from the night.
  it('drops the period after a failed lookup once it has ended', () => {
    const periods = replaceCurrentPeriod(
      new Map([['patji', period(minutesFromNow(-700), minutesFromNow(-1))]]),
      'patji',
      null,
      NOW,
    );
    expect(periods.has('patji')).toBe(false);
  });

  it('drops the period when the server says none is running', () => {
    const periods = replaceCurrentPeriod(
      new Map([['patji', NIGHT]]),
      'patji',
      lookup(null, null),
      NOW,
    );
    expect(periods.has('patji')).toBe(false);
  });
});

describe('chooseNextPeriodLoadDelay', () => {
  it('retries a failed lookup after a minute', () => {
    expect(chooseNextPeriodLoadDelay(null, NOW)).toBe(
      PERIOD_START_RETRY_MILLISECONDS,
    );
  });

  it('waits for the period to end', () => {
    expect(
      chooseNextPeriodLoadDelay(lookup(NIGHT, minutesFromNow(600)), NOW),
    ).toBe(600 * MILLISECONDS_PER_MINUTE);
  });

  // A phone clock ahead of the server's would otherwise see the boundary as past and ask in a loop.
  it('never asks again faster than a retry, even when the boundary looks past', () => {
    expect(
      chooseNextPeriodLoadDelay(lookup(NIGHT, minutesFromNow(-2)), NOW),
    ).toBe(PERIOD_START_RETRY_MILLISECONDS);
  });

  it('stops when there is no boundary to wait for', () => {
    expect(chooseNextPeriodLoadDelay(lookup(null, null), NOW)).toBeNull();
  });
});

describe('isBaselineDue', () => {
  it('asks once the sensor has spoken this period', () => {
    expect(
      isBaselineDue(pipesReading(minutesFromNow(0)), NIGHT, new Map(), NOW),
    ).toBe(true);
  });

  it('never asks about a sensor that has been quiet all period', () => {
    expect(
      isBaselineDue(pipesReading(minutesFromNow(-90)), NIGHT, new Map(), NOW),
    ).toBe(false);
  });

  it('waits for the period before asking', () => {
    expect(
      isBaselineDue(pipesReading(minutesFromNow(0)), undefined, new Map(), NOW),
    ).toBe(false);
  });

  it('does not ask again once it has a baseline', () => {
    const known = baselineOf(NIGHT.from, pipesReading(NIGHT.from));
    expect(
      isBaselineDue(pipesReading(minutesFromNow(0)), NIGHT, known, NOW),
    ).toBe(false);
  });

  it('asks again for a new period', () => {
    const known = baselineOf(minutesFromNow(-700), pipesReading(NIGHT.from));
    expect(
      isBaselineDue(pipesReading(minutesFromNow(0)), NIGHT, known, NOW),
    ).toBe(true);
  });

  it('asks again a minute after a failed request, not sooner', () => {
    const failedJustNow = baselineOf(NIGHT.from, null, NOW);
    const failedAMinuteAgo = baselineOf(
      NIGHT.from,
      null,
      NOW - PERIOD_START_RETRY_MILLISECONDS,
    );
    const live = pipesReading(minutesFromNow(0));
    expect(isBaselineDue(live, NIGHT, failedJustNow, NOW)).toBe(false);
    expect(isBaselineDue(live, NIGHT, failedAMinuteAgo, NOW)).toBe(true);
  });

  // A slow reply over WiFi must not be joined by a second request for the same row.
  it('never asks again while a request is still out', () => {
    const inFlight = baselineOf(NIGHT.from, null, null);
    expect(
      isBaselineDue(
        pipesReading(minutesFromNow(0)),
        NIGHT,
        inFlight,
        NOW + 10 * MILLISECONDS_PER_MINUTE,
      ),
    ).toBe(false);
  });
});

describe('buildPeriodStarts', () => {
  it("keeps only the running period's baselines", () => {
    const first = pipesReading(NIGHT.from);
    const starts = buildPeriodStarts(
      new Map([['patji', NIGHT]]),
      new Map<string, SensorBaseline>([
        [
          'patji/pipes',
          { periodFrom: NIGHT.from, reading: first, failedAt: null },
        ],
        [
          'patji/air',
          {
            periodFrom: minutesFromNow(-700),
            reading: { ...first, sensorId: 'air' },
            failedAt: null,
          },
        ],
      ]),
    );
    expect([...(starts.get('patji')?.readingsBySensor.keys() ?? [])]).toEqual([
      'pipes',
    ]);
    expect(starts.get('patji')?.kind).toBe('night');
  });
});

type Answer<Payload> = Payload | 'fail' | Observable<Payload>;

interface PeriodStartsAnswers {
  lookups: Answer<DayNightStats>[];
  firstReadings?: Answer<Reading[]>[];
}

interface StartedPeriodStarts {
  periodStarts: Signal<ReadonlyMap<string, PeriodStart>>;
  liveReadings: WritableSignal<readonly Reading[]>;
  lookedUpNodeIds: string[];
  firstReadingQueries: ReadingsQuery[];
  waitMilliseconds(milliseconds: number): void;
  hear(liveReadings: readonly Reading[]): void;
  closePage(): void;
}

function answerWith<Payload>(
  answer: Answer<Payload> | undefined,
): Observable<Payload> {
  if (answer === undefined) return NEVER;
  if (answer === 'fail') return throwError(() => new Error('unreachable'));
  if (answer instanceof Observable) return answer;
  return of(answer);
}

function startPeriodStarts(
  answers: PeriodStartsAnswers,
  heardFirst: readonly Reading[],
): StartedPeriodStarts {
  vi.setSystemTime(NOW);
  const lookedUpNodeIds: string[] = [];
  const firstReadingQueries: ReadingsQuery[] = [];
  const firstReadings = answers.firstReadings ?? [];
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()],
  });
  const api = {
    fetchDayNightStats: (query: ReadingsQuery) => {
      lookedUpNodeIds.push(query.nodeId ?? '');
      return answerWith(answers.lookups.shift());
    },
    fetchReadings: (query: ReadingsQuery) => {
      firstReadingQueries.push(query);
      return answerWith(firstReadings.shift());
    },
  };
  const pageInjector = createEnvironmentInjector(
    [{ provide: ApiService, useValue: api }],
    TestBed.inject(EnvironmentInjector),
  );
  const liveReadings = signal(heardFirst);
  const periodStarts = runInInjectionContext(pageInjector, () =>
    injectPeriodStarts(liveReadings),
  );
  TestBed.tick();
  return {
    periodStarts,
    liveReadings,
    lookedUpNodeIds,
    firstReadingQueries,
    waitMilliseconds: (milliseconds) => {
      vi.advanceTimersByTime(milliseconds);
      TestBed.tick();
    },
    hear: (heard) => {
      liveReadings.set(heard);
      TestBed.tick();
    },
    closePage: () => pageInjector.destroy(),
  };
}

function runningPeriod(
  kind: CurrentPeriod['kind'],
  from: string,
  nextBoundary: string | null,
): DayNightStats {
  return {
    periods: [{ kind, from, to: minutesFromNow(0), inProgress: true }],
    nextBoundary,
  } as DayNightStats;
}

function patjiPipes(createdAt: string): Reading {
  return { nodeId: 'patji', sensorId: 'pipes', createdAt } as Reading;
}

function baselineOfPatjiPipes(
  started: StartedPeriodStarts,
): Reading | undefined {
  return started.periodStarts().get('patji')?.readingsBySensor.get('pipes');
}

const NIGHT_BEGAN = minutesFromNow(-60);
const DAWN = minutesFromNow(30);

describe('injectPeriodStarts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("looks up each node's period once, however many readings arrive", () => {
    const started = startPeriodStarts(
      { lookups: [runningPeriod('night', NIGHT_BEGAN, DAWN)] },
      [
        patjiPipes(minutesFromNow(0)),
        { ...patjiPipes(minutesFromNow(0)), sensorId: 'air' },
      ],
    );
    started.hear([patjiPipes(minutesFromNow(0))]);
    expect(started.lookedUpNodeIds).toEqual(['patji']);
  });

  it("gives the running period its sensor's first reading", () => {
    const first = patjiPipes(minutesFromNow(-59));
    const started = startPeriodStarts(
      {
        lookups: [runningPeriod('night', NIGHT_BEGAN, DAWN)],
        firstReadings: [[first]],
      },
      [patjiPipes(minutesFromNow(0))],
    );
    expect(started.periodStarts().get('patji')?.kind).toBe('night');
    expect(baselineOfPatjiPipes(started)).toBe(first);
  });

  it("looks the period up again when it ends, then asks for the new period's first reading", () => {
    const firstAtDawn = patjiPipes(DAWN);
    const started = startPeriodStarts(
      {
        lookups: [
          runningPeriod('night', NIGHT_BEGAN, DAWN),
          runningPeriod('day', DAWN, minutesFromNow(600)),
        ],
        firstReadings: [[patjiPipes(NIGHT_BEGAN)], [firstAtDawn]],
      },
      [patjiPipes(minutesFromNow(0))],
    );

    started.waitMilliseconds(30 * MILLISECONDS_PER_MINUTE - 1);
    expect(started.lookedUpNodeIds).toHaveLength(1);

    started.waitMilliseconds(1);
    expect(started.lookedUpNodeIds).toHaveLength(2);
    expect(started.periodStarts().get('patji')?.kind).toBe('day');
    expect(started.firstReadingQueries).toHaveLength(1);

    started.hear([patjiPipes(minutesFromNow(31))]);
    expect(started.firstReadingQueries.map((query) => query.from)).toEqual([
      NIGHT_BEGAN,
      DAWN,
    ]);
    expect(baselineOfPatjiPipes(started)).toBe(firstAtDawn);
  });

  it('looks the period up again a minute after a failed lookup', () => {
    const started = startPeriodStarts(
      { lookups: ['fail', runningPeriod('night', NIGHT_BEGAN, DAWN)] },
      [patjiPipes(minutesFromNow(0))],
    );
    expect(started.periodStarts().has('patji')).toBe(false);

    started.waitMilliseconds(PERIOD_START_RETRY_MILLISECONDS - 1);
    expect(started.lookedUpNodeIds).toHaveLength(1);

    started.waitMilliseconds(1);
    expect(started.lookedUpNodeIds).toHaveLength(2);
    expect(started.periodStarts().get('patji')?.kind).toBe('night');
  });

  it('asks for a first reading again a minute after a failed request, not sooner', () => {
    const first = patjiPipes(minutesFromNow(-59));
    const started = startPeriodStarts(
      {
        lookups: [runningPeriod('night', NIGHT_BEGAN, DAWN)],
        firstReadings: ['fail', [first]],
      },
      [patjiPipes(minutesFromNow(0))],
    );

    started.waitMilliseconds(PERIOD_START_RETRY_MILLISECONDS - 1);
    expect(started.firstReadingQueries).toHaveLength(1);

    started.waitMilliseconds(1);
    expect(started.firstReadingQueries).toHaveLength(2);
    expect(baselineOfPatjiPipes(started)).toBe(first);
  });

  // setTimeout fires at once past its longest delay, which would ask again in a loop.
  it('never waits on a boundary too far off for a timer', () => {
    const tooFarOff = new Date(
      NOW + LONGEST_TIMEOUT_MILLISECONDS + MILLISECONDS_PER_MINUTE,
    ).toISOString();
    const started = startPeriodStarts(
      { lookups: [runningPeriod('night', NIGHT_BEGAN, tooFarOff)] },
      [patjiPipes(minutesFromNow(0))],
    );
    started.waitMilliseconds(PERIOD_START_RETRY_MILLISECONDS);
    expect(started.lookedUpNodeIds).toHaveLength(1);
  });

  it('stops asking once the page has closed', () => {
    const started = startPeriodStarts(
      {
        lookups: ['fail'],
        firstReadings: ['fail'],
      },
      [patjiPipes(minutesFromNow(0))],
    );
    started.closePage();
    started.waitMilliseconds(PERIOD_START_RETRY_MILLISECONDS * 2);
    expect(started.lookedUpNodeIds).toHaveLength(1);
  });

  it('ignores a lookup that answers after the page has closed', () => {
    const lateLookup = new Subject<DayNightStats>();
    const started = startPeriodStarts({ lookups: [lateLookup] }, [
      patjiPipes(minutesFromNow(0)),
    ]);
    started.closePage();
    lateLookup.next(runningPeriod('night', NIGHT_BEGAN, DAWN));
    started.waitMilliseconds(30 * MILLISECONDS_PER_MINUTE);
    expect(started.periodStarts().has('patji')).toBe(false);
    expect(started.lookedUpNodeIds).toHaveLength(1);
  });
});
