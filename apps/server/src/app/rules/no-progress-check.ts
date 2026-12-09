import { Injectable } from '@nestjs/common';
import type { NoProgressControl, RisingMetric } from '@tempestas/domain';
import { isOn } from '../devices/device-state';
import {
  BurnerAlarmCheck,
  WATCHED_ROLE,
  chooseMetric,
  hasOwnedBurner,
  isFanVenting,
  isOtherHeatWarming,
  isWithinSeconds,
  measureTrendRise,
  readSample,
  type BurnerObservation,
  type MetricSample,
} from './burner-watch';

export interface ProgressThresholds {
  /** How long after the on command a lit burner's output takes to show at the sensor. */
  settleSeconds: number;
  windowSeconds: number;
  /** A lit burner raises its zone by at least this over the window: ppm for CO2, degrees C for temperature. */
  minimumRise: number;
}

// A lit burner adds 88 ppm/min of CO2 behind a 4.5 min mixing lag, and about 1 C per 15 min; see docs/Safety.md layer 3.
export const PROGRESS_THRESHOLDS: Readonly<
  Record<RisingMetric, ProgressThresholds>
> = {
  co2: {
    settleSeconds: 600,
    windowSeconds: 300,
    minimumRise: 25,
  },
  temperature: {
    settleSeconds: 300,
    windowSeconds: 600,
    minimumRise: 0.1,
  },
};

// A raised alarm clears only on twice the rise that would have kept it down, so sensor noise cannot make it flicker.
const MULTIPLE_OF_RISE_TO_CLEAR_ALARM = 2;
// Lights, a heater or heat tape just turned off keep warming the zone about as long as the burner's own afterglow.
const OTHER_HEAT_AFTERWARM_SECONDS = 180;
// The burner's own 4.5 min mixing lag, rounded up: a fan just turned off still draws CO2 down at the sensor that long.
const FAN_MIXING_SECONDS = 300;

interface WatchedReading {
  turnedOnAt: Date;
  metric: RisingMetric;
  sample: MetricSample;
  thresholds: ProgressThresholds;
}

@Injectable()
export class NoProgressCheck extends BurnerAlarmCheck<NoProgressControl> {
  observe(observation: BurnerObservation): void {
    const turnedOnAt = findTurnedOnAt(observation);
    if (turnedOnAt === null) {
      this.forget(observation.zoneSlug);
      return;
    }
    this.forgetEarlierCommand(observation.zoneSlug, turnedOnAt);
    const reading = readWatchedReading(observation, turnedOnAt);
    // A tick with nothing to judge keeps a raised alarm: the burner may still be failing through it.
    if (reading === null) {
      this.forgetSamples(observation.zoneSlug);
      return;
    }
    this.measure(observation, reading);
  }

  findNoProgressControls(): NoProgressControl[] {
    return this.findAlarms();
  }

  private measure(
    observation: BurnerObservation,
    reading: WatchedReading,
  ): void {
    const { turnedOnAt, metric, sample, thresholds } = reading;
    const windowSamples = this.collectWindow(
      observation.zoneSlug,
      turnedOnAt,
      metric,
      sample,
      thresholds.windowSeconds,
    );
    if (windowSamples === null) return;
    const risenBy = measureTrendRise(windowSamples);
    const isRaised = this.isRaised(observation.zoneSlug);
    if (isMakingProgress(risenBy, thresholds, isRaised)) {
      this.clear(observation.zoneSlug);
      return;
    }
    this.raise(observation.zoneSlug, {
      zoneSlug: observation.zoneSlug,
      zoneName: observation.zoneName,
      role: WATCHED_ROLE,
      turnedOnAt: turnedOnAt.toISOString(),
      metric,
      risenBy,
    });
  }
}

// Null when there is nothing to judge the burner by this tick.
function readWatchedReading(
  observation: BurnerObservation,
  turnedOnAt: Date,
): WatchedReading | null {
  const metric = chooseMetric(observation);
  const sample = readSample(observation.climate, metric);
  if (sample === null) return null;
  const thresholds = PROGRESS_THRESHOLDS[metric];
  const isStillSettling = isWithinSeconds(
    sample.observedAt,
    turnedOnAt,
    thresholds.settleSeconds,
  );
  if (isStillSettling) return null;
  const isOtherHeatMasking = isOtherHeatWarming(
    observation,
    metric,
    sample.observedAt,
    OTHER_HEAT_AFTERWARM_SECONDS,
  );
  if (isOtherHeatMasking) return null;
  const isFanMasking = isFanVenting(
    observation,
    metric,
    sample.observedAt,
    FAN_MIXING_SECONDS,
  );
  if (isFanMasking) return null;
  return { turnedOnAt, metric, sample, thresholds };
}

// Null while none of the role's devices is on; else when the earliest still on was turned on.
function findTurnedOnAt(observation: BurnerObservation): Date | null {
  if (!hasOwnedBurner(observation)) return null;
  const onTimes = observation.devices
    .filter(isOn)
    .map((device) => device.onAt?.getTime())
    .filter((onTime): onTime is number => onTime !== undefined);
  return onTimes.length === 0 ? null : new Date(Math.min(...onTimes));
}

/** Whether the window's trend rose as a lit burner's would; a raised alarm needs a clearer rise to clear. */
export function isMakingProgress(
  risenBy: number,
  thresholds: ProgressThresholds,
  isRaised: boolean,
): boolean {
  const neededRise = isRaised
    ? thresholds.minimumRise * MULTIPLE_OF_RISE_TO_CLEAR_ALARM
    : thresholds.minimumRise;
  return risenBy >= neededRise;
}
