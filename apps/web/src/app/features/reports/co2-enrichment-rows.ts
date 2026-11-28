import type {
  Co2EnrichmentDay,
  RelayHours,
  ZoneCo2Enrichment,
} from '@tempestas/domain';
import { MILLISECONDS_PER_MINUTE, MINUTES_PER_HOUR } from '../../shared/time';
import {
  buildZoneFormatter,
  type InstantFormatter,
} from '../../shared/zone-formatter';
import { describeSensorSource } from '../zones/zone-words';
import { formatHours } from './runtime-trend';
import { formatPercent, PERIOD_DATE_FORMAT } from './time-in-range-rows';

export interface EnrichmentDayRow {
  from: string;
  label: string;
  averageCo2: string;
  belowTarget: string;
  generatorOn: string;
  exhaustWhileGeneratorOn: string;
  withoutReadings: string;
}

const MILLISECONDS_PER_HOUR = MINUTES_PER_HOUR * MILLISECONDS_PER_MINUTE;
const EMPTY_CELL = '—';

export function buildEnrichmentDayRows(
  zone: ZoneCo2Enrichment,
): EnrichmentDayRow[] {
  const formatDate = buildZoneFormatter(zone.timezone, PERIOD_DATE_FORMAT);
  return zone.days.map((day) => ({
    from: day.from,
    label: labelDay(day, formatDate),
    averageCo2: formatPpm(day.averageCo2Ppm),
    belowTarget:
      day.hoursBelowTarget === null
        ? EMPTY_CELL
        : formatHours(day.hoursBelowTarget),
    generatorOn: formatRelayHours(day.generator),
    exhaustWhileGeneratorOn:
      day.exhaustWhileGeneratorOn === null
        ? EMPTY_CELL
        : formatRelayHours(day.exhaustWhileGeneratorOn),
    withoutReadings: formatPercent(
      1 - day.hoursWithReadings / measureDayHours(day),
    ),
  }));
}

export function describeTarget(zone: ZoneCo2Enrichment): string {
  const source = describeSensorSource(zone.sensorSource);
  if (!hasTarget(zone)) {
    return `No target: no co2-burner rule here. CO₂ is read from ${source}.`;
  }
  return `Target: the CO₂ generator's ${zone.targetPpm} ppm on-setpoint, read from ${source}.`;
}

/** Over every day in the report, so one lean afternoon does not read as the month. */
export function summariseEnrichment(zone: ZoneCo2Enrichment): string[] {
  return [...describeCo2(zone), describeGenerator(zone)];
}

export function hasTarget(zone: ZoneCo2Enrichment): boolean {
  return zone.targetPpm !== null;
}

function describeCo2(zone: ZoneCo2Enrichment): string[] {
  const readHours = sumOverDays(zone.days, (day) => day.hoursWithReadings);
  if (readHours === 0) return ['No CO₂ readings in any of these days.'];
  const averagePpm =
    sumOverDays(
      zone.days,
      (day) => (day.averageCo2Ppm ?? 0) * day.hoursWithReadings,
    ) / readHours;
  const average = `Average ${formatPpm(averagePpm)} by day`;
  if (!hasTarget(zone)) return [`${average}.`];
  const shareBelow = formatPercent(
    sumOverDays(zone.days, (day) => day.hoursBelowTarget ?? 0) / readHours,
  );
  return [`${average}, ${shareBelow} of read hours below the target.`];
}

function describeGenerator(zone: ZoneCo2Enrichment): string {
  const generatorHours = formatRelayHours(
    sumRelayHours(zone.days, (day) => day.generator),
  );
  const generator = `Generator on ${generatorHours}`;
  if (!zone.hasExhaustFan) return `${generator}; no exhaust fan in this zone.`;
  const exhaustHours = formatRelayHours(
    sumRelayHours(zone.days, (day) => day.exhaustWhileGeneratorOn),
  );
  return `${generator}, with the exhaust fan running for ${exhaustHours} of it.`;
}

function sumRelayHours(
  days: readonly Co2EnrichmentDay[],
  readHours: (day: Co2EnrichmentDay) => RelayHours | null,
): RelayHours {
  return {
    hoursOn: sumOverDays(days, (day) => readHours(day)?.hoursOn ?? 0),
    hoursUnknown: sumOverDays(days, (day) => readHours(day)?.hoursUnknown ?? 0),
  };
}

function labelDay(day: Co2EnrichmentDay, formatDate: InstantFormatter): string {
  const date = formatDate(Date.parse(day.from));
  return day.inProgress ? `${date} (today)` : date;
}

// Unknown is shown apart, never folded into off.
function formatRelayHours(hours: RelayHours): string {
  const hoursOn = formatHours(hours.hoursOn);
  if (hours.hoursUnknown === 0) return hoursOn;
  return `${hoursOn} (${formatHours(hours.hoursUnknown)} unknown)`;
}

function formatPpm(ppm: number | null): string {
  if (ppm === null) return EMPTY_CELL;
  return `${Math.round(ppm)} ppm`;
}

function measureDayHours(day: Co2EnrichmentDay): number {
  return (Date.parse(day.to) - Date.parse(day.from)) / MILLISECONDS_PER_HOUR;
}

function sumOverDays(
  days: readonly Co2EnrichmentDay[],
  readValue: (day: Co2EnrichmentDay) => number,
): number {
  return days.reduce((total, day) => total + readValue(day), 0);
}
