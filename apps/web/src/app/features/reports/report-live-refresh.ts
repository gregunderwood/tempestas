import { effect, inject, untracked, type Signal } from '@angular/core';
import type { LiveSource } from '../../core/live-source';
import { RealtimeService } from '../../core/realtime.service';
import {
  findReadingDueARefresh,
  type ZoneReadingsReport,
} from './report-refresh';
import { describeStaleSensorHolds } from './stale-sensor-refresh';

export function refreshWhenADeviceSwitchesOrANodeComesAndGoes(
  source: LiveSource<unknown>,
): void {
  const realtime = inject(RealtimeService);
  refreshOncePushesChange(source, [realtime.devicePushes, realtime.nodePushes]);
}

// A node going quiet, coming back or rebooting announces itself, so its pushes are enough.
export function refreshWhenANodeChanges(source: LiveSource<unknown>): void {
  refreshOncePushesChange(source, [inject(RealtimeService).nodePushes]);
}

// The leader writes a period before it publishes the cycle that shows it, so the refetch finds the row.
export function refreshWhenSensorsGoStaleOrRecover(
  source: LiveSource<unknown>,
): void {
  const realtime = inject(RealtimeService);
  let lastStaleSensorHolds = describeStaleSensorHolds(
    realtime.latestRulesCycle(),
  );
  effect(() => {
    const staleSensorHolds = describeStaleSensorHolds(
      realtime.latestRulesCycle(),
    );
    if (staleSensorHolds === lastStaleSensorHolds) return;
    lastStaleSensorHolds = staleSensorHolds;
    untracked(() => source.refresh());
  });
}

// The running period moves with every reading, with nothing switching.
export function refreshAsReadingsArrive(
  source: LiveSource<ZoneReadingsReport>,
  refreshMilliseconds: number,
): void {
  const realtime = inject(RealtimeService);
  let refreshedForReadingAtMs = 0;
  effect(() => {
    const report = source.latest()?.payload;
    if (!report) return;
    const dueReadingMs = findReadingDueARefresh(
      report,
      Object.values(realtime.readings()),
      refreshedForReadingAtMs,
      refreshMilliseconds,
    );
    if (dueReadingMs === null) return;
    refreshedForReadingAtMs = dueReadingMs;
    untracked(() => source.refresh());
  });
}

function refreshOncePushesChange(
  source: LiveSource<unknown>,
  pushes: readonly Signal<unknown>[],
): void {
  const pushesAtStart = pushes.map((pushSignal) => pushSignal());
  effect(() => {
    const currentPushes = pushes.map((pushSignal) => pushSignal());
    const hasNewPush = currentPushes.some(
      (current, index) => current !== pushesAtStart[index],
    );
    if (!hasNewPush) return;
    untracked(() => source.refresh());
  });
}
