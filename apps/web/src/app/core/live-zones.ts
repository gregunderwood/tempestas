import { computed, inject, type Signal } from '@angular/core';
import type { Zone } from '@tempestas/domain';
import { ApiService } from './api.service';
import { applyNewerPushes } from './apply-newer-pushes';
import { injectLiveSource, type SourceState } from './live-source';
import { RealtimeService } from './realtime.service';

export interface LiveZones {
  zones: Signal<Zone[]>;
  sourceState: Signal<SourceState>;
  refresh(): void;
}

export function injectLiveZones(): LiveZones {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource((options) => api.fetchZones(options));
  return {
    zones: computed(() =>
      applyNewerPushes(source.latest(), realtime.zonePushes()),
    ),
    sourceState: source.sourceState,
    refresh: source.refresh,
  };
}
