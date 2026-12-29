import { Injectable } from '@nestjs/common';
import type { RisingMetric, StuckOnControl } from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { isOn } from '../devices/device-state';
import {
  BurnerAlarmCheck,
  WATCHED_ROLE,
  chooseMetric,
  hasOwnedBurner,
  isOtherHeatWarming,
  isWithinSeconds,
  measureTrendRise,
  readSample,
  sliceWindow,
  type BurnerObservation,
  type MetricSample,
} from './burner-watch';

export interface RiseThresholds {
  /** How long after the off command the zone may still rise from what the burner left in flight. */
  drainSeconds: number;
  windowSeconds: number;
  /** How long after the off command a rise may first raise the alarm; a stuck relay shows itself well within it. */
  watchSeconds: number;
  /** In ppm for CO2, degrees C for temperature. */
  minimumRise: number;
}

// CO2 overshoots for 2-3 min after a burner's off command; a stuck one nets some +45 ppm/min.
export const RISE_THRESHOLDS: Readonly<Record<RisingMetric, RiseThresholds>> = {
  co2: {
    drainSeconds: 120,
    windowSeconds: 60,
    watchSeconds: 600,
    minimumRise: 25,
  },
  temperature: {
    drainSeconds: 180,
    windowSeconds: 600,
    watchSeconds: 1200,
    minimumRise: 0.3,
  },
};

// A rise in each half of the window, so a single high reading cannot raise the alarm.
const MINIMUM_SHARE_OF_RISE_PER_HALF = 1 / 3;
// A raised alarm stays while the window's trend keeps half the rise, so sensor noise cannot clear it.
const MINIMUM_SHARE_OF_RISE_TO_KEEP_ALARM = 1 / 2;

interface WatchedReading {
  turnedOffAt: Date;
  metric: RisingMetric;
  sample: MetricSample;
  thresholds: RiseThresholds;
}

@Injectable()
export class StuckOnCheck extends BurnerAlarmCheck<StuckOnControl> {
  observe(observation: BurnerObservation): void {
    const turnedOffAt = findTurnedOffAt(observation);
    if (turnedOffAt === null) {
      this.forget(observation.zoneSlug);
      return;
    }
    this.forgetEarlierCommand(observation.zoneSlug, turnedOffAt);
    const reading = readWatchedReading(observation, turnedOffAt);
    // A tick with nothing to judge keeps a raised alarm: the burner may still be burning through it.
    if (reading === null) return;
    if (this.isPastWatch(observation.zoneSlug, reading)) {
      this.forget(observation.zoneSlug);
      return;
    }
    this.measure(observation, reading);
  }

  findStuckOnControls(): StuckOnControl[] {
    return this.findAlarms();
  }

  private measure(
    observation: BurnerObservation,
    reading: WatchedReading,
  ): void {
    const { turnedOffAt, metric, sample, thresholds } = reading;
    const samples = this.collectWindow(
      observation.zoneSlug,
      turnedOffAt,
      metric,
      sample,
      thresholds.windowSeconds,
    );
    if (samples === null) return;
    const risenBy = this.isRaised(observation.zoneSlug)
      ? measureRiseKeepingAlarm(samples, thresholds)
      : measureSustainedRise(samples, thresholds);
    if (risenBy === null) {
      this.clear(observation.zoneSlug);
      return;
    }
    this.raise(observation.zoneSlug, {
      zoneSlug: observation.zoneSlug,
      zoneName: observation.zoneName,
      role: WATCHED_ROLE,
      turnedOffAt: turnedOffAt.toISOString(),
      metric,
      risenBy,
    });
  }

  // An alarm already raised keeps watching; past the watch, a new rise has some other cause.
  private isPastWatch(zoneSlug: string, reading: WatchedReading): boolean {
    if (this.isRaised(zoneSlug)) return false;
    const watchEndsAt =
      reading.turnedOffAt.getTime() +
      reading.thresholds.watchSeconds * MILLISECONDS_PER_SECOND;
    return reading.sample.observedAt.getTime() >= watchEndsAt;
  }
}

// Null when there is nothing to judge the burner by this tick.
function readWatchedReading(
  observation: BurnerObservation,
  turnedOffAt: Date,
): WatchedReading | null {
  const metric = chooseMetric(observation);
  const sample = readSample(observation.climate, metric);
  if (sample === null) return null;
  const thresholds = RISE_THRESHOLDS[metric];
  const { drainSeconds } = thresholds;
  const isStillDraining = isWithinSeconds(
    sample.observedAt,
    turnedOffAt,
    drainSeconds,
  );
  if (isStillDraining) return null;
  if (isOtherHeatWarming(observation, metric, sample.observedAt, drainSeconds))
    return null;
  return { turnedOffAt, metric, sample, thresholds };
}

// Null while any of the role's devices is on, or none has been turned off: then nothing is stuck.
function findTurnedOffAt(observation: BurnerObservation): Date | null {
  if (!hasOwnedBurner(observation)) return null;
  if (observation.devices.some(isOn)) return null;
  const offTimes = observation.devices
    .map((device) => device.offAt?.getTime())
    .filter((offTime): offTime is number => offTime !== undefined);
  return offTimes.length === 0 ? null : new Date(Math.max(...offTimes));
}

/** How far the samples rose over the window, or null unless the rise was steady across all of it. */
export function measureSustainedRise(
  samples: readonly MetricSample[],
  thresholds: RiseThresholds,
): number | null {
  const windowSamples = sliceWindow(samples, thresholds.windowSeconds);
  if (windowSamples === null) return null;
  const windowValues = windowSamples.map((sample) => sample.value);

  const baseline = windowValues[0];
  const middle = windowValues[Math.floor(windowValues.length / 2)];
  const newest = windowValues[windowValues.length - 1];
  const minimumHalfRise =
    thresholds.minimumRise * MINIMUM_SHARE_OF_RISE_PER_HALF;
  const hasFallenBelowBaseline = windowValues.some((value) => value < baseline);
  const hasRisenThroughBothHalves =
    middle - baseline >= minimumHalfRise && newest - middle >= minimumHalfRise;
  const risenBy = newest - baseline;
  if (
    hasFallenBelowBaseline ||
    !hasRisenThroughBothHalves ||
    risenBy < thresholds.minimumRise
  ) {
    return null;
  }
  return risenBy;
}

/** The window's rise along its least-squares trend, or null when that falls well short of the minimum. */
export function measureRiseKeepingAlarm(
  samples: readonly MetricSample[],
  thresholds: RiseThresholds,
): number | null {
  const windowSamples = sliceWindow(samples, thresholds.windowSeconds);
  if (windowSamples === null) return null;
  const risenBy = measureTrendRise(windowSamples);
  const minimumRiseToKeepAlarm =
    thresholds.minimumRise * MINIMUM_SHARE_OF_RISE_TO_KEEP_ALARM;
  return risenBy < minimumRiseToKeepAlarm ? null : risenBy;
}
