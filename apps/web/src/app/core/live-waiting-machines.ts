import { computed, inject, type Signal } from '@angular/core';
import type { WaitingMachine } from '@tempestas/domain';
import { ApiService } from './api.service';
import {
  injectLiveSource,
  isNewerThanFetch,
  type FetchedPayload,
} from './live-source';
import {
  RealtimeService,
  type PushedWaitingMachines,
} from './realtime.service';

export interface LiveWaitingMachines {
  machines: Signal<WaitingMachine[]>;
  refresh(): void;
}

// A push carries every waiting machine, so the newer of it and the fetch is the whole truth.
export function chooseNewerWaitingMachines(
  fetched: FetchedPayload<WaitingMachine[]> | null,
  pushed: PushedWaitingMachines | null,
): WaitingMachine[] {
  if (pushed && (!fetched || isNewerThanFetch(pushed, fetched))) {
    return pushed.machines;
  }
  return fetched?.payload ?? [];
}

export function injectLiveWaitingMachines(): LiveWaitingMachines {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource(
    (options) => api.fetchWaitingMachines(options),
    () => realtime.waitingMachinesPush() !== null,
  );
  return {
    machines: computed(() =>
      chooseNewerWaitingMachines(
        source.latest(),
        realtime.waitingMachinesPush(),
      ),
    ),
    refresh: source.refresh,
  };
}
