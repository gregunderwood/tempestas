import { computed, inject, type Signal } from '@angular/core';
import type { SensorCalibration } from '@tempestas/domain';
import { ApiService } from './api.service';
import {
  injectLiveSource,
  isNewerThanFetch,
  type FetchedPayload,
  type SourceState,
} from './live-source';
import { RealtimeService, type PushedCalibrations } from './realtime.service';

export interface LiveCalibrations {
  calibrations: Signal<SensorCalibration[]>;
  sourceState: Signal<SourceState>;
  refresh(): void;
}

// A push carries every calibration, so the newer of it and the fetch is the whole truth.
export function chooseNewerCalibrations(
  fetched: FetchedPayload<SensorCalibration[]> | null,
  pushed: PushedCalibrations | null,
): SensorCalibration[] {
  if (pushed && (!fetched || isNewerThanFetch(pushed, fetched))) {
    return pushed.calibrations;
  }
  return fetched?.payload ?? [];
}

export function injectLiveCalibrations(): LiveCalibrations {
  const api = inject(ApiService);
  const realtime = inject(RealtimeService);
  const source = injectLiveSource(
    (options) => api.fetchCalibrations(options),
    () => realtime.calibrationsPush() !== null,
  );
  return {
    calibrations: computed(() =>
      chooseNewerCalibrations(source.latest(), realtime.calibrationsPush()),
    ),
    sourceState: source.sourceState,
    refresh: source.refresh,
  };
}
