import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  EnvironmentInjector,
  createEnvironmentInjector,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { NEVER, Subject, of, throwError, type Observable } from 'rxjs';
import {
  createFakeRealtime,
  type FakeRealtime,
} from '../testing/fake-realtime';
import {
  REQUEST_TIMEOUT_MILLISECONDS,
  FIRST_RETRY_AFTER_MILLISECONDS,
  LONGEST_RETRY_AFTER_MILLISECONDS,
  waitBeforeRetry,
  hasLoadedOnce,
  isCurrent,
  hasFallenBehind,
  areSourcesCurrent,
  injectLiveSource,
  type LiveSource,
} from './live-source';
import type { RequestOptions } from './background-request';
import { RealtimeService } from './realtime.service';

interface StartedSource {
  source: LiveSource<string>;
  realtime: FakeRealtime;
  closePage(): void;
}

function startSource(
  request: (options: RequestOptions) => Observable<string>,
  hasPushedSnapshot?: () => boolean,
): StartedSource {
  const realtime = createFakeRealtime();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: RealtimeService, useValue: realtime },
    ],
  });
  const pageInjector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const source = runInInjectionContext(pageInjector, () =>
    injectLiveSource(request, hasPushedSnapshot),
  );
  TestBed.tick();
  return { source, realtime, closePage: () => pageInjector.destroy() };
}

function reconnect(realtime: FakeRealtime): void {
  realtime.reconnectCount.update((count) => count + 1);
  TestBed.tick();
}

const offline = (): Observable<string> =>
  throwError(() => new Error('offline'));

function answerInTurn(
  ...answers: Observable<string>[]
): (options: RequestOptions) => Observable<string> {
  return () => answers.shift() ?? NEVER;
}

describe('hasLoadedOnce', () => {
  it('is true once a payload has arrived, even if a later request failed', () => {
    expect(hasLoadedOnce('loaded')).toBe(true);
    expect(hasLoadedOnce('out-of-date')).toBe(true);
  });

  it('is false until the first payload arrives', () => {
    expect(hasLoadedOnce('loading')).toBe(false);
    expect(hasLoadedOnce('failed')).toBe(false);
  });
});

describe('isCurrent and hasFallenBehind', () => {
  it('counts only a source whose newest request answered as current', () => {
    expect(isCurrent('loaded')).toBe(true);
    expect(isCurrent('out-of-date')).toBe(false);
    expect(isCurrent('loading')).toBe(false);
  });

  it('says a source has fallen behind once a request failed, but not while it loads', () => {
    expect(hasFallenBehind('failed')).toBe(true);
    expect(hasFallenBehind('out-of-date')).toBe(true);
    expect(hasFallenBehind('loading')).toBe(false);
    expect(hasFallenBehind('loaded')).toBe(false);
  });
});

describe('areSourcesCurrent', () => {
  it('is true only when every source answered and the socket is up', () => {
    expect(areSourcesCurrent(['loaded', 'loaded'], true)).toBe(true);
    expect(areSourcesCurrent(['loaded', 'out-of-date'], true)).toBe(false);
  });

  it('is false while the socket is down, since pushes are being missed', () => {
    expect(areSourcesCurrent(['loaded', 'loaded'], false)).toBe(false);
  });
});

describe('injectLiveSource', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is loading until the first response, then loaded', () => {
    const response = new Subject<string>();
    const { source } = startSource(() => response);
    expect(source.sourceState()).toBe('loading');
    response.next('first');
    expect(source.sourceState()).toBe('loaded');
    expect(source.latest()?.payload).toBe('first');
  });

  it('has failed when the first request fails', () => {
    const { source } = startSource(offline);
    expect(source.sourceState()).toBe('failed');
  });

  it('gives up on a request that never answers', () => {
    const { source } = startSource(() => NEVER);
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MILLISECONDS);
    expect(source.sourceState()).toBe('failed');
  });

  it('tries a failed request again without waiting for a reconnect', () => {
    const { source } = startSource(answerInTurn(offline(), of('second try')));
    expect(source.sourceState()).toBe('failed');
    vi.advanceTimersByTime(FIRST_RETRY_AFTER_MILLISECONDS);
    expect(source.sourceState()).toBe('loaded');
    expect(source.latest()?.payload).toBe('second try');
  });

  it('keeps the last response but calls it out of date when a refresh fails', () => {
    const { source } = startSource(answerInTurn(of('first'), offline()));
    source.refresh();
    expect(source.sourceState()).toBe('out-of-date');
    expect(source.latest()?.payload).toBe('first');
  });

  it('fetches again on every reconnect, and the new response is used', () => {
    const request = vi.fn(answerInTurn(of('before the drop'), of('after')));
    const { source, realtime } = startSource(request);
    reconnect(realtime);
    expect(request).toHaveBeenCalledTimes(2);
    expect(source.latest()?.payload).toBe('after');
  });

  it('ignores an older response that arrives after a newer one', () => {
    const slowRequest = new Subject<string>();
    const fastRequest = new Subject<string>();
    const { source } = startSource(answerInTurn(slowRequest, fastRequest));
    source.refresh();
    fastRequest.next('newer');
    slowRequest.next('older');
    expect(source.latest()?.payload).toBe('newer');
  });

  it('ignores an older request failing after a newer one answered', () => {
    const slowRequest = new Subject<string>();
    const { source } = startSource(answerInTurn(slowRequest, of('newer')));
    source.refresh();
    slowRequest.error(new Error('offline'));
    expect(source.sourceState()).toBe('loaded');
  });

  it('keeps an older answer arriving after a newer failure, still out of date', () => {
    const slowRequest = new Subject<string>();
    const { source } = startSource(answerInTurn(slowRequest, offline()));
    source.refresh();
    slowRequest.next('older');
    expect(source.latest()?.payload).toBe('older');
    expect(source.sourceState()).toBe('out-of-date');
  });

  it('counts a complete snapshot pushed over the socket as loaded, even after a failed request', () => {
    const hasPushedSnapshot = signal(false);
    const { source } = startSource(offline, hasPushedSnapshot);
    expect(source.sourceState()).toBe('failed');
    hasPushedSnapshot.set(true);
    expect(source.sourceState()).toBe('loaded');
  });

  it('stops fetching once its page has closed', () => {
    const request = vi.fn(offline);
    const { realtime, closePage } = startSource(request);
    closePage();
    reconnect(realtime);
    vi.advanceTimersByTime(FIRST_RETRY_AFTER_MILLISECONDS);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('ignores an answer that arrives after its page has closed', () => {
    const lateAnswer = new Subject<string>();
    const { source, closePage } = startSource(() => lateAnswer);
    closePage();
    lateAnswer.next('late');
    expect(source.latest()).toBeNull();
  });

  it('sends nothing when refreshed after its page has closed', () => {
    const afterClose = new Subject<string>();
    const { source, closePage } = startSource(
      answerInTurn(of('first'), afterClose),
    );
    closePage();
    source.refresh();
    expect(afterClose.observed).toBe(false);
  });

  it('keeps one retry waiting when refreshed while a retry is pending', () => {
    const request = vi.fn(answerInTurn(offline(), new Subject<string>()));
    const { source } = startSource(request);
    source.refresh();
    vi.advanceTimersByTime(FIRST_RETRY_AFTER_MILLISECONDS);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('asks in the foreground first, and in the background when retrying or reconnecting', () => {
    const request = vi.fn(answerInTurn(offline(), of('retried'), of('again')));
    const { realtime } = startSource(request);
    vi.advanceTimersByTime(FIRST_RETRY_AFTER_MILLISECONDS);
    reconnect(realtime);
    expect(request.mock.calls.map(([options]) => options.isBackground)).toEqual(
      [false, true, true],
    );
  });

  it('waits twice as long after each failure in a row, up to a minute', () => {
    expect([1, 2, 3, 4, 5].map(waitBeforeRetry)).toEqual([
      10_000,
      20_000,
      40_000,
      LONGEST_RETRY_AFTER_MILLISECONDS,
      LONGEST_RETRY_AFTER_MILLISECONDS,
    ]);
  });
});
