import { computed, inject, type Signal } from '@angular/core';
import type { WaitingBox } from '@tempestas/domain';
import { ApiService } from './api.service';
import {
  injectLiveSource,
  isNewerThanFetch,
  type FetchedPayload,
} from './live-source';
import { RealtimeService, type PushedWaitingBoxes } from './realtime.service';

export interface LiveWaitingBoxes {
  boxes: Signal<WaitingBox[]>;
  refresh(): void;
}

// A push carries every waiting box, so the newer of it and the fetch is the whole truth.
export function chooseNewerWaitingBoxes(
  fetched: FetchedPayload<WaitingBox[]> | null,
  pushed: PushedWaitingBoxes | null,
): WaitingBox[] {
  if (pushed && (!fetched || isNewerThanFetch(pushed, fetched))) {
    return pushed.boxes;
  }
  return fetched?.payload ?? [];
}

export function injectLiveWaitingBoxes(): LiveWaitingBoxes {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource(
    (options) => api.fetchWaitingBoxes(options),
    () => realtime.waitingBoxesPush() !== null,
  );
  return {
    boxes: computed(() =>
      chooseNewerWaitingBoxes(source.latest(), realtime.waitingBoxesPush()),
    ),
    refresh: source.refresh,
  };
}
