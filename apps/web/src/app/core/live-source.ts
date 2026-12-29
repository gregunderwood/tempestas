import {
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout, type Observable } from 'rxjs';
import {
  IN_BACKGROUND,
  IN_FOREGROUND,
  type RequestOptions,
} from './background-request';
import { RealtimeService } from './realtime.service';

export const REQUEST_TIMEOUT_MILLISECONDS = 15_000;
export const FIRST_RETRY_AFTER_MILLISECONDS = 10_000;
export const LONGEST_RETRY_AFTER_MILLISECONDS = 60_000;

export type SourceState = 'loading' | 'loaded' | 'out-of-date' | 'failed';

export function hasLoadedOnce(state: SourceState): boolean {
  return state === 'loaded' || state === 'out-of-date';
}

export function isCurrent(state: SourceState): boolean {
  return state === 'loaded';
}

// Without the socket a source misses pushes, so its last answer can no longer be trusted as current.
export function areSourcesCurrent(
  states: readonly SourceState[],
  isSocketConnected: boolean,
): boolean {
  return isSocketConnected && states.every(isCurrent);
}

export function hasFallenBehind(state: SourceState): boolean {
  return state === 'failed' || state === 'out-of-date';
}

export interface FetchedPayload<Payload> {
  payload: Payload;
  requestedAt: number;
}

export interface LiveSource<Payload> {
  latest: Signal<FetchedPayload<Payload> | null>;
  sourceState: Signal<SourceState>;
  refresh(): void;
}

export function injectLiveSource<Payload>(
  request: (options: RequestOptions) => Observable<Payload>,
  hasPushedSnapshot: () => boolean = () => false,
): LiveSource<Payload> {
  const requests = new SourceRequests(request, inject(DestroyRef));
  const refresh = (): void => requests.send(IN_FOREGROUND);
  refresh();
  refreshOnEveryReconnect(inject(RealtimeService), () =>
    requests.send(IN_BACKGROUND),
  );

  return {
    latest: requests.latest,
    sourceState: computed(() =>
      describeSourceState({
        hasPushedSnapshot: hasPushedSnapshot(),
        hasFetchedPayload: requests.latest() !== null,
        hasNewestRequestFailed: requests.hasNewestRequestFailed(),
      }),
    ),
    refresh,
  };
}

interface SourceFacts {
  hasPushedSnapshot: boolean;
  hasFetchedPayload: boolean;
  hasNewestRequestFailed: boolean;
}

// A push received after the request was sent is at least as new as what it returned.
export function isNewerThanFetch(
  push: { receivedAt: number },
  fetched: FetchedPayload<unknown>,
): boolean {
  return push.receivedAt >= fetched.requestedAt;
}

export function waitBeforeRetry(consecutiveFailures: number): number {
  const doubledWait =
    FIRST_RETRY_AFTER_MILLISECONDS * 2 ** (consecutiveFailures - 1);
  return Math.min(doubledWait, LONGEST_RETRY_AFTER_MILLISECONDS);
}

function describeSourceState(facts: SourceFacts): SourceState {
  if (facts.hasPushedSnapshot) return 'loaded';
  if (facts.hasFetchedPayload) {
    return facts.hasNewestRequestFailed ? 'out-of-date' : 'loaded';
  }
  return facts.hasNewestRequestFailed ? 'failed' : 'loading';
}

// A change made while the socket was down is only seen by fetching again.
function refreshOnEveryReconnect(
  realtime: RealtimeService,
  refresh: () => void,
): void {
  const reconnectsAtStart = realtime.reconnectCount();
  effect(() => {
    if (realtime.reconnectCount() > reconnectsAtStart) untracked(refresh);
  });
}

class SourceRequests<Payload> {
  readonly latest = signal<FetchedPayload<Payload> | null>(null);
  readonly hasNewestRequestFailed = signal(false);
  private requestsSent = 0;
  private newestAnsweredRequest = 0;
  private consecutiveFailures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly request: (options: RequestOptions) => Observable<Payload>,
    private readonly destroyRef: DestroyRef,
  ) {
    destroyRef.onDestroy(() => clearTimeout(this.retryTimer));
  }

  send(options: RequestOptions): void {
    clearTimeout(this.retryTimer);
    this.requestsSent += 1;
    const requestNumber = this.requestsSent;
    const requestedAt = Date.now();
    this.request(options)
      .pipe(
        timeout(REQUEST_TIMEOUT_MILLISECONDS),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (payload) =>
          this.acceptPayload(requestNumber, { payload, requestedAt }),
        error: () => this.recordFailure(requestNumber),
      });
  }

  private acceptPayload(
    requestNumber: number,
    fetched: FetchedPayload<Payload>,
  ): void {
    if (requestNumber < this.newestAnsweredRequest) return;
    this.newestAnsweredRequest = requestNumber;
    this.latest.set(fetched);
    if (this.isNewest(requestNumber)) {
      this.consecutiveFailures = 0;
      this.hasNewestRequestFailed.set(false);
    }
  }

  private recordFailure(requestNumber: number): void {
    if (!this.isNewest(requestNumber)) return;
    this.hasNewestRequestFailed.set(true);
    this.consecutiveFailures += 1;
    this.retryTimer = setTimeout(
      () => this.send(IN_BACKGROUND),
      waitBeforeRetry(this.consecutiveFailures),
    );
  }

  private isNewest(requestNumber: number): boolean {
    return requestNumber === this.requestsSent;
  }
}
