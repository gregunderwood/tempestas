import { Injectable } from '@nestjs/common';
import {
  DeviceRole,
  type ClimateSample,
  type RisingMetric,
  type StuckOnControl,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { isOn, type DeviceTimes } from '../devices/device-state';
import { isDaytime } from './rules.engine';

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

// Several samples, and a rise in each half of the window, so a single high reading cannot raise the alarm.
export const MINIMUM_RISING_SAMPLES = 4;
const MINIMUM_SHARE_OF_RISE_PER_HALF = 1 / 3;
// A raised alarm stays while the window's trend keeps half the rise, so sensor noise cannot clear it.
const MINIMUM_SHARE_OF_RISE_TO_KEEP_ALARM = 1 / 2;

const WATCHED_ROLE = DeviceRole.Co2Generator;

// These warm the zone too, so while one runs a temperature rise says nothing about the burner.
export const OTHER_HEAT_ROLES: readonly DeviceRole[] = [
  DeviceRole.Lights,
  DeviceRole.Heater,
  DeviceRole.HeatTape,
];

export interface MetricSample {
  observedAt: Date;
  value: number;
}

export interface StuckOnInput {
  zoneSlug: string;
  zoneName: string;
  config: ZoneRulesConfig;
  minutesSinceMidnightLocal: number;
  /** Undefined while the role's sensors are stale or missing. */
  climate: ClimateSample | undefined;
  devices: readonly DeviceTimes[];
  /** The zone's devices in OTHER_HEAT_ROLES. */
  otherHeatSources: readonly DeviceTimes[];
}

interface WatchedReading {
  turnedOffAt: Date;
  metric: RisingMetric;
  sample: MetricSample;
  thresholds: RiseThresholds;
}

interface WatchedBurner {
  turnedOffAt: Date;
  metric: RisingMetric;
  samples: MetricSample[];
}

// Alarms only: nothing here commands a device, so a false alarm can never switch a burner.
@Injectable()
export class StuckOnCheck {
  private readonly watchedBurners = new Map<string, WatchedBurner>();
  private readonly stuckOnControls = new Map<string, StuckOnControl>();

  observe(input: StuckOnInput): void {
    const turnedOffAt = findTurnedOffAt(input);
    if (turnedOffAt === null) {
      this.forget(input.zoneSlug);
      return;
    }
    this.forgetEarlierOffCommand(input.zoneSlug, turnedOffAt);
    const reading = readWatchedReading(input, turnedOffAt);
    // A tick with nothing to judge keeps a raised alarm: the burner may still be burning through it.
    if (reading === null) return;
    if (this.isPastWatch(input.zoneSlug, reading)) {
      this.forget(input.zoneSlug);
      return;
    }
    this.measure(input, reading);
  }

  findStuckOnControls(): StuckOnControl[] {
    return [...this.stuckOnControls.values()];
  }

  forgetAll(): void {
    this.watchedBurners.clear();
    this.stuckOnControls.clear();
  }

  forgetZonesOtherThan(zoneSlugs: readonly string[]): void {
    const keptSlugs = new Set(zoneSlugs);
    for (const zoneSlug of [...this.watchedBurners.keys()]) {
      if (!keptSlugs.has(zoneSlug)) this.forget(zoneSlug);
    }
  }

  private measure(input: StuckOnInput, reading: WatchedReading): void {
    const { turnedOffAt, metric, sample, thresholds } = reading;
    const watched = this.watch(input.zoneSlug, turnedOffAt, metric);
    addIfNewer(watched.samples, sample);
    dropSamplesBeforeBaseline(watched.samples, thresholds);
    if (!hasWholeWindow(watched.samples, thresholds)) return;
    const risenBy = this.isRaised(input.zoneSlug)
      ? measureRiseKeepingAlarm(watched.samples, thresholds)
      : measureSustainedRise(watched.samples, thresholds);
    if (risenBy === null) {
      this.stuckOnControls.delete(input.zoneSlug);
      return;
    }
    this.stuckOnControls.set(input.zoneSlug, {
      zoneSlug: input.zoneSlug,
      zoneName: input.zoneName,
      role: WATCHED_ROLE,
      turnedOffAt: turnedOffAt.toISOString(),
      metric,
      risenBy,
    });
  }

  private isRaised(zoneSlug: string): boolean {
    return this.stuckOnControls.has(zoneSlug);
  }

  // An alarm already raised keeps watching; past the watch, a new rise has some other cause.
  private isPastWatch(zoneSlug: string, reading: WatchedReading): boolean {
    if (this.isRaised(zoneSlug)) return false;
    const watchEndsAt =
      reading.turnedOffAt.getTime() +
      reading.thresholds.watchSeconds * MILLISECONDS_PER_SECOND;
    return reading.sample.observedAt.getTime() >= watchEndsAt;
  }

  private forgetEarlierOffCommand(zoneSlug: string, turnedOffAt: Date): void {
    const watched = this.watchedBurners.get(zoneSlug);
    const isEarlierOffCommand =
      watched !== undefined &&
      watched.turnedOffAt.getTime() !== turnedOffAt.getTime();
    if (isEarlierOffCommand) this.forget(zoneSlug);
  }

  private watch(
    zoneSlug: string,
    turnedOffAt: Date,
    metric: RisingMetric,
  ): WatchedBurner {
    const watched = this.watchedBurners.get(zoneSlug);
    if (watched?.metric === metric) return watched;
    const freshWatch: WatchedBurner = { turnedOffAt, metric, samples: [] };
    this.watchedBurners.set(zoneSlug, freshWatch);
    return freshWatch;
  }

  private forget(zoneSlug: string): void {
    this.watchedBurners.delete(zoneSlug);
    this.stuckOnControls.delete(zoneSlug);
  }
}

// Null when there is nothing to judge the burner by this tick.
function readWatchedReading(
  input: StuckOnInput,
  turnedOffAt: Date,
): WatchedReading | null {
  const metric = chooseMetric(input);
  const sample = readSample(input.climate, metric);
  if (sample === null) return null;
  const thresholds = RISE_THRESHOLDS[metric];
  if (isStillDraining(sample.observedAt, turnedOffAt, thresholds)) return null;
  const isOtherHeatWarming =
    metric === 'temperature' &&
    input.otherHeatSources.some((device) =>
      isWarming(device, sample.observedAt, thresholds),
    );
  if (isOtherHeatWarming) return null;
  return { turnedOffAt, metric, sample, thresholds };
}

// Null while any of the role's devices is on, or none has been turned off: then nothing is stuck.
function findTurnedOffAt(input: StuckOnInput): Date | null {
  const isWatchedRoleOwned =
    input.config.enabledRoles.includes(WATCHED_ROLE) &&
    input.config.rules[WATCHED_ROLE]?.kind === 'co2-burner';
  if (!isWatchedRoleOwned || input.devices.length === 0) return null;
  if (input.devices.some(isOn)) return null;
  const offTimes = input.devices
    .map((device) => device.offAt?.getTime())
    .filter((offTime): offTime is number => offTime !== undefined);
  return offTimes.length === 0 ? null : new Date(Math.max(...offTimes));
}

// By night CO2 rises from the plants alone, so only the heat says the burner is burning.
function chooseMetric(input: StuckOnInput): RisingMetric {
  return isDaytime(input.minutesSinceMidnightLocal, input.config.daylight)
    ? 'co2'
    : 'temperature';
}

function readSample(
  climate: ClimateSample | undefined,
  metric: RisingMetric,
): MetricSample | null {
  if (!climate) return null;
  const value = metric === 'co2' ? climate.co2Ppm : climate.temperatureC;
  if (value === null) return null;
  return { observedAt: new Date(climate.observedAt), value };
}

function isStillDraining(
  observedAt: Date,
  turnedOffAt: Date,
  thresholds: RiseThresholds,
): boolean {
  const drainedAt =
    turnedOffAt.getTime() + thresholds.drainSeconds * MILLISECONDS_PER_SECOND;
  return observedAt.getTime() < drainedAt;
}

// A heater just turned off still overshoots, as the burner does.
function isWarming(
  device: DeviceTimes,
  observedAt: Date,
  thresholds: RiseThresholds,
): boolean {
  if (isOn(device)) return true;
  return (
    device.offAt !== null &&
    isStillDraining(observedAt, device.offAt, thresholds)
  );
}

// The rules tick re-reads a sample that has not changed, which would count one reading many times.
function addIfNewer(samples: MetricSample[], sample: MetricSample): void {
  const newest = samples.at(-1);
  if (newest && sample.observedAt.getTime() <= newest.observedAt.getTime()) {
    return;
  }
  samples.push(sample);
}

function dropSamplesBeforeBaseline(
  samples: MetricSample[],
  thresholds: RiseThresholds,
): void {
  const baselineIndex = findBaselineIndex(samples, thresholds);
  if (baselineIndex > 0) samples.splice(0, baselineIndex);
}

// Samples are in time order; the baseline is the last one a whole window before the newest.
function findBaselineIndex(
  samples: readonly MetricSample[],
  thresholds: RiseThresholds,
): number {
  const newest = samples.at(-1);
  if (!newest) return -1;
  const windowStart =
    newest.observedAt.getTime() -
    thresholds.windowSeconds * MILLISECONDS_PER_SECOND;
  const firstInWindowIndex = samples.findIndex(
    (sample) => sample.observedAt.getTime() > windowStart,
  );
  return firstInWindowIndex - 1;
}

function hasWholeWindow(
  samples: readonly MetricSample[],
  thresholds: RiseThresholds,
): boolean {
  const baselineIndex = findBaselineIndex(samples, thresholds);
  return (
    baselineIndex !== -1 &&
    samples.length - baselineIndex >= MINIMUM_RISING_SAMPLES
  );
}

/** How far the samples rose over the window, or null unless the rise was steady across all of it. */
export function measureSustainedRise(
  samples: readonly MetricSample[],
  thresholds: RiseThresholds,
): number | null {
  if (!hasWholeWindow(samples, thresholds)) return null;
  const windowValues = samples
    .slice(findBaselineIndex(samples, thresholds))
    .map((sample) => sample.value);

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
  if (!hasWholeWindow(samples, thresholds)) return null;
  const windowSamples = samples.slice(findBaselineIndex(samples, thresholds));
  const risenBy = measureTrendRise(windowSamples);
  const minimumRiseToKeepAlarm =
    thresholds.minimumRise * MINIMUM_SHARE_OF_RISE_TO_KEEP_ALARM;
  return risenBy < minimumRiseToKeepAlarm ? null : risenBy;
}

function measureTrendRise(windowSamples: readonly MetricSample[]): number {
  const baselineTime = windowSamples[0].observedAt.getTime();
  const points = windowSamples.map((sample) => ({
    elapsed: sample.observedAt.getTime() - baselineTime,
    value: sample.value,
  }));
  const meanElapsed = mean(points.map((point) => point.elapsed));
  const meanValue = mean(points.map((point) => point.value));
  const covariance = sum(
    points.map(
      (point) => (point.elapsed - meanElapsed) * (point.value - meanValue),
    ),
  );
  const elapsedVariance = sum(
    points.map((point) => (point.elapsed - meanElapsed) ** 2),
  );
  const slope = covariance / elapsedVariance;
  const windowElapsed = points[points.length - 1].elapsed;
  return slope * windowElapsed;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function mean(values: readonly number[]): number {
  return sum(values) / values.length;
}
