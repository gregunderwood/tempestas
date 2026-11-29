import type { NodeId } from '../nodes/node.model';
import type { SensorSource } from '../zones/zone.model';

export const CO2_ENRICHMENT_DEFAULT_DAYS = 30;
export const CO2_ENRICHMENT_MAX_DAYS = 90;
/** Each probe's CO2 is averaged, and judged against the target, in stretches this long. */
export const CO2_ENRICHMENT_BUCKET_MINUTES = 5;
/** A reading counts until the next one, but never for longer than this, so a gap is not read as enriched. */
export const CO2_ENRICHMENT_LONGEST_HELD_MINUTES = 1;

export interface Co2EnrichmentQuery {
  /** Daylight periods over this many days, the running one included. */
  days?: number;
}

/** One relay role's hours in a stretch: unknown is whatever is neither known on nor known off. */
export interface RelayHours {
  hoursOn: number;
  hoursUnknown: number;
}

export interface Co2EnrichmentDay {
  from: string;
  to: string;
  inProgress: boolean;
  /** Weighted by how long each reading held, read the way the burner rule reads CO2; null with no readings. */
  averageCo2Ppm: number | null;
  hoursWithReadings: number;
  /** Null when the zone has no CO2 target. */
  hoursBelowTarget: number | null;
  generator: RelayHours;
  /** The exhaust fan's hours within the generator's hours on; null when the zone has no exhaust fan. */
  exhaustWhileGeneratorOn: RelayHours | null;
}

export interface ZoneCo2Enrichment {
  zoneId: string;
  zoneSlug: string;
  zoneName: string;
  timezone: string;
  /** The nodes whose probes the report reads. */
  nodeIds: NodeId[];
  /** The `co2-burner` rule's CO2 on-setpoint, below which it enriches; null without one. */
  targetPpm: number | null;
  /** The CO2 generator rule's sensor source, or the zone's default. */
  sensorSource: SensorSource;
  hasExhaustFan: boolean;
  /** Newest first. */
  days: Co2EnrichmentDay[];
}

export interface Co2EnrichmentReport {
  days: number;
  generatedAt: string;
  /** Only zones with a CO2 probe and a CO2 generator. */
  zones: ZoneCo2Enrichment[];
}
