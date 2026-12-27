import {
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import type { ReleaseStatus, UpgradeAccepted } from '@tempestas/domain';
import {
  advanceUpgradeProgress,
  resumeUpgradeProgress,
  startUpgradeProgress,
  type UpgradeEvent,
  type UpgradeProgress,
  type UpgradeSubject,
} from '@tempestas/system-upgrade';

// A status is pushed only when it changes, so a request nobody takes would otherwise wait in silence.
export const WAITING_CHECK_MILLISECONDS = 10_000;

export interface UpgradeTracker {
  progress: Signal<UpgradeProgress | null>;
  start(accepted: UpgradeAccepted, runningVersion: string | null): void;
}

/** What the page's live connection says, and what an upgrade there moves. */
export interface UpgradeTrackerSource {
  release: Signal<ReleaseStatus | null | undefined>;
  isConnected: Signal<boolean>;
  subject: Signal<UpgradeSubject>;
}

/** Follows one upgrade from the socket alone: each release status, and the socket going and coming back. */
export function injectUpgradeTracker(
  source: UpgradeTrackerSource,
): UpgradeTracker {
  const progress = signal<UpgradeProgress | null>(null);
  const apply = (event: UpgradeEvent): void =>
    progress.update((current) =>
      current ? advanceUpgradeProgress(current, event) : current,
    );

  const readLatestStatus = (): void => {
    const release = untracked(source.release);
    if (release && untracked(source.isConnected)) {
      apply({ kind: 'status', release, at: Date.now() });
    }
  };

  effect(() => {
    const release = source.release();
    if (!release) return;
    const at = Date.now();
    untracked(() => {
      if (progress() === null) {
        progress.set(resumeUpgradeProgress(release, at, source.subject()));
        return;
      }
      apply({ kind: 'status', release, at });
    });
  });

  let wasConnected = untracked(source.isConnected);
  effect(() => {
    const isConnected = source.isConnected();
    if (isConnected === wasConnected) return;
    wasConnected = isConnected;
    untracked(() =>
      apply({ kind: isConnected ? 'connection-back' : 'connection-lost' }),
    );
  });

  const waitingCheck = setInterval(() => {
    if (untracked(progress)?.isTaken === false) {
      readLatestStatus();
    }
  }, WAITING_CHECK_MILLISECONDS);
  inject(DestroyRef).onDestroy(() => clearInterval(waitingCheck));

  return {
    progress: progress.asReadonly(),
    start: (accepted, runningVersion) => {
      progress.set(
        startUpgradeProgress(
          accepted,
          runningVersion,
          Date.now(),
          untracked(source.subject),
        ),
      );
      // The outcome of a request taken at once can arrive before the answer that accepted it.
      readLatestStatus();
    },
  };
}
