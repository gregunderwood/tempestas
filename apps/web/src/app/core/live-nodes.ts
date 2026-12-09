import { computed, inject, type Signal } from '@angular/core';
import type { Node } from '@tempestas/domain';
import { ApiService } from './api.service';
import { applyNewerPushes } from './apply-newer-pushes';
import { injectLiveSource, type SourceState } from './live-source';
import { RealtimeService } from './realtime.service';

export interface LiveNodes {
  nodes: Signal<Node[]>;
  sourceState: Signal<SourceState>;
  refresh(): void;
}

export function injectLiveNodes(): LiveNodes {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource((options) => api.fetchNodes(options));
  return {
    nodes: computed(() =>
      applyNewerPushes(source.latest(), realtime.nodePushes()),
    ),
    sourceState: source.sourceState,
    refresh: source.refresh,
  };
}
