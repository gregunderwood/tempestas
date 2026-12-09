import type { DeviceRole } from '../devices/device.model';
import type { NodeId } from '../nodes/node.model';

/** Five options, deliberately, not a predicate language. `node:` aggregates by mean. */
export type SensorSource =
  'mean' | 'max' | 'min' | `node:${NodeId}` | `sensor:${NodeId}/${string}`;

export interface SensorPolicy {
  source: SensorSource;
  /** An older sample is omitted, collapsing staleness into "no sensor". */
  maxAgeMs?: number;
}

/** `hold` leaves a human to decide where failing either way can harm the crop. */
export type StalePolicy = 'hold' | 'on' | 'off';

/** Local wall-clock `HH:MM`. Start inclusive, end exclusive, may cross midnight. */
export interface DaylightWindow {
  start: string;
  end: string;
}

interface RoleRuleBase {
  onStale: StalePolicy;
  /** Overrides the zone's default sensor policy for this role only. */
  sensor?: SensorPolicy;
}

/** Comparisons are strict, so the setpoints sit inside the dead band. */
interface ThermostatBand {
  mode: 'heat' | 'cool';
  onAtC: number;
  offAtC: number;
}

export interface ThermostatRule extends RoleRuleBase, ThermostatBand {
  kind: 'thermostat';
}

/** Unconditionally off outside the zone's daylight window. */
export interface DaylightThermostatRule extends RoleRuleBase, ThermostatBand {
  kind: 'daylight-thermostat';
}

/** CO2 enrichment by day, frost protection by night: night never consults CO2. */
export interface Co2BurnerRule extends RoleRuleBase {
  kind: 'co2-burner';
  dayOffAtC: number;
  nightOnBelowC: number;
  /** A dead band, not one setpoint: a single threshold makes a combustion appliance chatter. */
  co2OnPpm: number;
  co2OffPpm: number;
}

/** A fixed menu: a new kind is a code change with tests, never a config change. */
export type RoleRule = ThermostatRule | DaylightThermostatRule | Co2BurnerRule;

export type RoleRuleKind = RoleRule['kind'];

export interface ZoneRulesConfig {
  /** Explicit, never inferred from which devices or rules exist. */
  enabledRoles: DeviceRole[];
  sensorPolicy: {
    default: SensorPolicy;
  };
  /** Must cover every enabled role. */
  rules: Partial<Record<DeviceRole, RoleRule>>;
  /** Shared by every rule that reads it, so lights and burner agree on when night is. */
  daylight?: DaylightWindow;
  /** IANA zone, never the host locale. */
  timezone: string;
}

export interface Zone {
  id: string;
  slug: string;
  displayName: string;
  rulesConfig: ZoneRulesConfig;
  updatedAt: string;
}

/** Lowercase words joined by single hyphens, such as `seed-room`. */
export const ZONE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A new zone's rules start off; only its name and its clock are chosen. */
export interface CreateZonePayload {
  slug: string;
  displayName: string;
  /** IANA zone name, such as `America/Vancouver`. */
  timezone: string;
}

export interface NewZoneDefaults {
  /** The server's own timezone, which a new zone starts with. */
  timezone: string;
}

// Split from their letters by NFKD, so "é" becomes "e" rather than a hyphen.
const COMBINING_MARKS = /[\u0300-\u036f]/g;
const RUNS_OUTSIDE_A_SLUG = /[^a-z0-9]+/g;
const HYPHENS_AT_EITHER_END = /^-+|-+$/g;

export function deriveZoneSlug(displayName: string): string {
  return displayName
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(RUNS_OUTSIDE_A_SLUG, '-')
    .replace(HYPHENS_AT_EITHER_END, '');
}
