import {
  DeviceRole,
  type ClimateSample,
  type RisingMetric,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { isOn, type DeviceTimes } from '../devices/device-state';
import { isDaytime } from './rules.engine';

export const WATCHED_ROLE = DeviceRole.Co2Generator;

// These warm the zone too, so while one runs a temperature change says nothing about the burner.
export const OTHER_HEAT_ROLES: readonly DeviceRole[] = [
  DeviceRole.Lights,
  DeviceRole.Heater,
  DeviceRole.HeatTape,
];

// The fan clears CO2 several times faster than a lit burner adds it, so while it runs a CO2 change says nothing about the burner.
export const VENTING_ROLES: readonly DeviceRole[] = [DeviceRole.ExhaustFan];

// Several samples across a window, so a single odd reading cannot decide it.
export const MINIMUM_WINDOW_SAMPLES = 4;

export interface MetricSample {
  observedAt: Date;
  value: number;
}

export interface BurnerObservation {
  zoneSlug: string;
  zoneName: string;
  config: ZoneRulesConfig;
  minutesSinceMidnightLocal: number;
  /** Undefined while the role's sensors are stale or missing. */
  climate: ClimateSample | undefined;
  devices: readonly DeviceTimes[];
  /** The zone's devices in OTHER_HEAT_ROLES. */
  otherHeatSources: readonly DeviceTimes[];
  /** The zone's devices in VENTING_ROLES. */
  ventingSources: readonly DeviceTimes[];
}

interface WatchedBurner {
  commandedAt: Date;
  metric: RisingMetric;
  samples: MetricSample[];
}

// Alarms only: nothing here commands a device, so a false alarm can never switch a burner.
export abstract class BurnerAlarmCheck<Alarm> {
  private readonly watchedBurners = new Map<string, WatchedBurner>();
  private readonly alarms = new Map<string, Alarm>();

  findAlarms(): Alarm[] {
    return [...this.alarms.values()];
  }

  forgetAll(): void {
    this.watchedBurners.clear();
    this.alarms.clear();
  }

  forgetZonesOtherThan(zoneSlugs: readonly string[]): void {
    const keptSlugs = new Set(zoneSlugs);
    for (const zoneSlug of [...this.watchedBurners.keys()]) {
      if (!keptSlugs.has(zoneSlug)) this.forget(zoneSlug);
    }
  }

  protected raise(zoneSlug: string, alarm: Alarm): void {
    this.alarms.set(zoneSlug, alarm);
  }

  protected clear(zoneSlug: string): void {
    this.alarms.delete(zoneSlug);
  }

  protected isRaised(zoneSlug: string): boolean {
    return this.alarms.has(zoneSlug);
  }

  protected forget(zoneSlug: string): void {
    this.watchedBurners.delete(zoneSlug);
    this.alarms.delete(zoneSlug);
  }

  // Readings from before a gap would fit a trend across it, as if the zone had changed within one window.
  protected forgetSamples(zoneSlug: string): void {
    this.watchedBurners.get(zoneSlug)?.samples.splice(0);
  }

  protected forgetEarlierCommand(zoneSlug: string, commandedAt: Date): void {
    const watched = this.watchedBurners.get(zoneSlug);
    const isEarlierCommand =
      watched !== undefined &&
      watched.commandedAt.getTime() !== commandedAt.getTime();
    if (isEarlierCommand) this.forget(zoneSlug);
  }

  /** The watch's samples once they span a whole window, its baseline first; null until they do. */
  protected collectWindow(
    zoneSlug: string,
    commandedAt: Date,
    metric: RisingMetric,
    sample: MetricSample,
    windowSeconds: number,
  ): readonly MetricSample[] | null {
    const watched = this.watch(zoneSlug, commandedAt, metric);
    addIfNewer(watched.samples, sample);
    dropSamplesBeforeBaseline(watched.samples, windowSeconds);
    return hasWholeWindow(watched.samples, windowSeconds)
      ? watched.samples
      : null;
  }

  private watch(
    zoneSlug: string,
    commandedAt: Date,
    metric: RisingMetric,
  ): WatchedBurner {
    const watched = this.watchedBurners.get(zoneSlug);
    if (watched?.metric === metric) return watched;
    const freshWatch: WatchedBurner = { commandedAt, metric, samples: [] };
    this.watchedBurners.set(zoneSlug, freshWatch);
    return freshWatch;
  }
}

export function hasOwnedBurner(observation: BurnerObservation): boolean {
  return (
    observation.config.enabledRoles.includes(WATCHED_ROLE) &&
    observation.config.rules[WATCHED_ROLE]?.kind === 'co2-burner' &&
    observation.devices.length > 0
  );
}

// By night CO2 rises from the plants alone, so only the heat says the burner is burning.
export function chooseMetric(observation: BurnerObservation): RisingMetric {
  return isDaytime(
    observation.minutesSinceMidnightLocal,
    observation.config.daylight,
  )
    ? 'co2'
    : 'temperature';
}

export function readSample(
  climate: ClimateSample | undefined,
  metric: RisingMetric,
): MetricSample | null {
  if (!climate) return null;
  const value = metric === 'co2' ? climate.co2Ppm : climate.temperatureC;
  if (value === null) return null;
  return { observedAt: new Date(climate.observedAt), value };
}

export function isWithinSeconds(
  observedAt: Date,
  since: Date,
  seconds: number,
): boolean {
  const endsAt = since.getTime() + seconds * MILLISECONDS_PER_SECOND;
  return observedAt.getTime() < endsAt;
}

// A heat source just turned off still warms the zone for a while, as the burner does.
export function isOtherHeatWarming(
  observation: BurnerObservation,
  metric: RisingMetric,
  observedAt: Date,
  afterwarmSeconds: number,
): boolean {
  if (metric !== 'temperature') return false;
  return observation.otherHeatSources.some((device) =>
    isOnOrJustOff(device, observedAt, afterwarmSeconds),
  );
}

export function isFanVenting(
  observation: BurnerObservation,
  metric: RisingMetric,
  observedAt: Date,
  mixingSeconds: number,
): boolean {
  if (metric !== 'co2') return false;
  return observation.ventingSources.some((device) =>
    isOnOrJustOff(device, observedAt, mixingSeconds),
  );
}

function isOnOrJustOff(
  device: DeviceTimes,
  observedAt: Date,
  seconds: number,
): boolean {
  return (
    isOn(device) ||
    (device.offAt !== null &&
      isWithinSeconds(observedAt, device.offAt, seconds))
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
  windowSeconds: number,
): void {
  const baselineIndex = findBaselineIndex(samples, windowSeconds);
  if (baselineIndex > 0) samples.splice(0, baselineIndex);
}

// Samples are in time order; the baseline is the last one a whole window before the newest.
function findBaselineIndex(
  samples: readonly MetricSample[],
  windowSeconds: number,
): number {
  const newest = samples.at(-1);
  if (!newest) return -1;
  const windowStart =
    newest.observedAt.getTime() - windowSeconds * MILLISECONDS_PER_SECOND;
  const firstInWindowIndex = samples.findIndex(
    (sample) => sample.observedAt.getTime() > windowStart,
  );
  return firstInWindowIndex - 1;
}

function hasWholeWindow(
  samples: readonly MetricSample[],
  windowSeconds: number,
): boolean {
  const baselineIndex = findBaselineIndex(samples, windowSeconds);
  return (
    baselineIndex !== -1 &&
    samples.length - baselineIndex >= MINIMUM_WINDOW_SAMPLES
  );
}

/** The last whole window of the samples, its baseline first, or null when they do not span one. */
export function sliceWindow(
  samples: readonly MetricSample[],
  windowSeconds: number,
): readonly MetricSample[] | null {
  if (!hasWholeWindow(samples, windowSeconds)) return null;
  return samples.slice(findBaselineIndex(samples, windowSeconds));
}

/** How far the window's least-squares trend rises from its first sample to its last; negative when it falls. */
export function measureTrendRise(
  windowSamples: readonly MetricSample[],
): number {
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
