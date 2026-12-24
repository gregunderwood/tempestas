import { effect, inject, signal, untracked, type Signal } from '@angular/core';
import type { UpgradeAccepted } from '@tempestas/domain';
import {
  advanceUpgradeProgress,
  resumeUpgradeProgress,
  startUpgradeProgress,
  type UpgradeEvent,
  type UpgradeProgress,
} from '@tempestas/system-upgrade';
import { RealtimeService } from '../../core/realtime.service';

export interface UpgradeTracker {
  progress: Signal<UpgradeProgress | null>;
  start(accepted: UpgradeAccepted, runningVersion: string | null): void;
}

/** Follows one upgrade from the socket alone: each system status, and the socket going and coming back. */
export function injectUpgradeTracker(): UpgradeTracker {
  const realtime = inject(RealtimeService);
  const progress = signal<UpgradeProgress | null>(null);
  const apply = (event: UpgradeEvent): void =>
    progress.update((current) =>
      current ? advanceUpgradeProgress(current, event) : current,
    );

  effect(() => {
    const release = realtime.status()?.release;
    if (!release) return;
    const at = Date.now();
    untracked(() => {
      if (progress() === null) {
        progress.set(resumeUpgradeProgress(release, at));
        return;
      }
      apply({ kind: 'status', release, at });
    });
  });

  let wasConnected = untracked(realtime.connected);
  effect(() => {
    const isConnected = realtime.connected();
    if (isConnected === wasConnected) return;
    wasConnected = isConnected;
    untracked(() =>
      apply({ kind: isConnected ? 'connection-back' : 'connection-lost' }),
    );
  });

  return {
    progress: progress.asReadonly(),
    start: (accepted, runningVersion) =>
      progress.set(startUpgradeProgress(accepted, runningVersion, Date.now())),
  };
}
