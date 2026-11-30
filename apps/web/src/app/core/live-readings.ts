import { computed, inject, type Signal } from '@angular/core';
import { buildSensorKey, type Reading } from '@tempestas/domain';
import { ApiService } from './api.service';
import { injectLiveSource, type SourceState } from './live-source';
import { RealtimeService } from './realtime.service';

export interface LiveReadings {
  readings: Signal<Reading[]>;
  sourceState: Signal<SourceState>;
}

export function mergeLatestReadings(
  fetched: Reading[],
  pushed: Record<string, Reading>,
): Reading[] {
  const latestBySensor = new Map(
    fetched.map((reading) => [buildSensorKey(reading), reading]),
  );
  for (const reading of Object.values(pushed)) {
    const known = latestBySensor.get(buildSensorKey(reading));
    if (!known || isAtLeastAsNew(reading, known)) {
      latestBySensor.set(buildSensorKey(reading), reading);
    }
  }
  return [...latestBySensor.values()];
}

function isAtLeastAsNew(candidate: Reading, known: Reading): boolean {
  return Date.parse(candidate.createdAt) >= Date.parse(known.createdAt);
}

export function injectLiveReadings(): LiveReadings {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource((options) =>
    api.fetchLatestReadings(options),
  );
  return {
    readings: computed(() =>
      mergeLatestReadings(source.latest()?.payload ?? [], realtime.readings()),
    ),
    sourceState: source.sourceState,
  };
}
