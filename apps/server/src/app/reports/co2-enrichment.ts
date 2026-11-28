import type {
  Co2EnrichmentDay,
  RelayHours,
  RelayState,
  SensorSource,
  ZoneCo2Enrichment,
} from '@tempestas/domain';
import { roundTo } from '../common/rounding';
import { MILLISECONDS_PER_HOUR } from '../common/time-units';
import type { Span } from '../devices/relay-spans';
import type { HeldBucketRow } from '../readings/readings.service';
import {
  pickSourceValue,
  selectSource,
  type ProbeValue,
} from '../rules/climate-resolver';
import type { PeriodWindow } from './report-periods';
import type { ReportZone } from './report-zone';
import {
  intersectStretches,
  measureStretches,
  mergeStretches,
  type Stretch,
} from './stretches';

export interface ZoneCo2EnrichmentInput {
  zone: ReportZone;
  targetPpm: number | null;
  sensorSource: SensorSource;
  /** Newest first. */
  days: readonly PeriodWindow[];
  /** This zone's probes' CO2 only, every day in one window. */
  co2Buckets: readonly HeldBucketRow[];
  /** Every span of the zone's CO2 generators. */
  generatorSpans: readonly Span[];
  /** Every span of the zone's exhaust fans; null when it has none. */
  exhaustFanSpans: readonly Span[] | null;
}

interface HeldProbeValue extends ProbeValue {
  heldMs: number;
}

interface ZoneBucket {
  atMs: number;
  probes: HeldProbeValue[];
}

interface SourceReading {
  co2Ppm: number;
  heldMs: number;
}

interface RelayStretches {
  onStretches: Stretch[];
  hours: RelayHours;
}

const HOUR_DECIMALS = 2;

export function summariseZoneCo2Enrichment(
  input: ZoneCo2EnrichmentInput,
): ZoneCo2Enrichment {
  const zoneBuckets = groupProbesByBucket(input.co2Buckets);
  return {
    zoneId: input.zone.id,
    zoneSlug: input.zone.slug,
    zoneName: input.zone.displayName,
    timezone: input.zone.timezone,
    nodeIds: input.zone.nodeIds,
    targetPpm: input.targetPpm,
    sensorSource: input.sensorSource,
    hasExhaustFan: input.exhaustFanSpans !== null,
    days: input.days.map((day) => summariseDay(day, zoneBuckets, input)),
  };
}

function summariseDay(
  day: PeriodWindow,
  zoneBuckets: readonly ZoneBucket[],
  input: ZoneCo2EnrichmentInput,
): Co2EnrichmentDay {
  const readings = zoneBuckets
    .filter((bucket) => isWithinDay(bucket.atMs, day))
    .flatMap((bucket) => readBySource(bucket, input.sensorSource));
  const generator = measureRelayWithin(input.generatorSpans, [toStretch(day)]);
  return {
    from: day.from.toISOString(),
    to: day.to.toISOString(),
    inProgress: day.inProgress,
    averageCo2Ppm: averageByHold(readings),
    hoursWithReadings: toHours(sumHeldMs(readings)),
    hoursBelowTarget: countHoursBelow(readings, input.targetPpm),
    generator: generator.hours,
    exhaustWhileGeneratorOn:
      input.exhaustFanSpans === null
        ? null
        : measureRelayWithin(input.exhaustFanSpans, generator.onStretches)
            .hours,
  };
}

function groupProbesByBucket(rows: readonly HeldBucketRow[]): ZoneBucket[] {
  const bucketsByStart = new Map<number, ZoneBucket>();
  for (const row of rows) {
    const atMs = row.at.getTime();
    const bucket = bucketsByStart.get(atMs) ?? { atMs, probes: [] };
    bucket.probes.push({
      nodeId: row.nodeId,
      sensorId: row.sensorId,
      value: row.average,
      heldMs: row.heldMs,
    });
    bucketsByStart.set(atMs, bucket);
  }
  return [...bucketsByStart.values()];
}

// Read as the burner rule reads it, so a stretch its source did not report is a stretch without readings.
function readBySource(
  bucket: ZoneBucket,
  sensorSource: SensorSource,
): SourceReading[] {
  const sourceProbes = selectSource(bucket.probes, sensorSource);
  const co2Ppm = pickSourceValue(sourceProbes, sensorSource);
  if (co2Ppm === null) return [];
  return [
    {
      co2Ppm,
      heldMs: Math.max(...sourceProbes.map((probe) => probe.heldMs)),
    },
  ];
}

function averageByHold(readings: readonly SourceReading[]): number | null {
  const heldMs = sumHeldMs(readings);
  if (heldMs === 0) return null;
  const weightedTotal = readings.reduce(
    (total, reading) => total + reading.co2Ppm * reading.heldMs,
    0,
  );
  return Math.round(weightedTotal / heldMs);
}

// Strictly below, as the burner rule compares: at the on-setpoint it does not enrich.
function countHoursBelow(
  readings: readonly SourceReading[],
  targetPpm: number | null,
): number | null {
  if (targetPpm === null) return null;
  return toHours(
    sumHeldMs(readings.filter((reading) => reading.co2Ppm < targetPpm)),
  );
}

// Unknown is whatever is neither known on nor known off, so a gap in history is never counted as off.
function measureRelayWithin(
  spans: readonly Span[],
  within: readonly Stretch[],
): RelayStretches {
  const onStretches = intersectStretches(stretchesInState(spans, 'on'), within);
  const offStretches = intersectStretches(
    stretchesInState(spans, 'off'),
    within,
  );
  const onMs = measureStretches(onStretches);
  const offOnlyMs =
    measureStretches(offStretches) -
    measureStretches(intersectStretches(offStretches, onStretches));
  const unknownMs = Math.max(measureStretches(within) - onMs - offOnlyMs, 0);
  return {
    onStretches,
    hours: { hoursOn: toHours(onMs), hoursUnknown: toHours(unknownMs) },
  };
}

function stretchesInState(
  spans: readonly Span[],
  state: RelayState,
): Stretch[] {
  return mergeStretches(spans.filter((span) => span.state === state));
}

function toStretch(day: PeriodWindow): Stretch {
  return { fromMs: day.from.getTime(), toMs: day.to.getTime() };
}

// A bucket belongs to the day that holds its start, as in time in range.
function isWithinDay(instantMs: number, day: PeriodWindow): boolean {
  return instantMs >= day.from.getTime() && instantMs < day.to.getTime();
}

function sumHeldMs(readings: readonly SourceReading[]): number {
  return readings.reduce((total, reading) => total + reading.heldMs, 0);
}

function toHours(milliseconds: number): number {
  return roundTo(milliseconds / MILLISECONDS_PER_HOUR, HOUR_DECIMALS);
}
