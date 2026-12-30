import type { GpioLevel } from '../devices/device.model';
import {
  isSameBoardSettings,
  type BoardSettings,
  type BootLevel,
} from './board-settings.model';
import type {
  NodeConfigLine,
  NodeConfigSensor,
  RefusedPin,
} from '../hardware/mqtt-contract';

/** BCM 0 and 1 carry the HAT ID EEPROM; 28 and up are not on the 40-pin header. */
export const LOWEST_HEADER_PIN = 2;
export const HIGHEST_HEADER_PIN = 27;

/** The agent's own dead-man when nobody has chosen one, and the shortest anyone may choose. */
export const DEFAULT_DEAD_MAN_S = 30;
export const MIN_DEAD_MAN_S = DEFAULT_DEAD_MAN_S;
export const MAX_DEAD_MAN_S = 900;

export const NO_SENSOR: NodeConfigSensor = { kind: 'none' };

export enum NodeConfigurationOutcome {
  Sent = 'sent',
  Accepted = 'accepted',
  Refused = 'refused',
  /** The server stopped waiting. An answer that arrives later still replaces it. */
  NoAnswer = 'no-answer',
}

/** One device's line as the node's configuration would claim it. */
export interface NodeConfigurationLine {
  deviceId: string;
  deviceName: string;
  pin: number;
  onLevel: GpioLevel;
  isOnWhenCutOff: boolean | null;
  /** The level the node holds the line at while cut off; null until a person chooses. */
  failsafe: GpioLevel | null;
}

export interface NodeConfigurationSend {
  id: string;
  revision: number;
  sensor: NodeConfigSensor;
  lines: NodeConfigLine[];
  /** Null when it carried none, which leaves the node on its default. */
  deadManS: number | null;
  /** Null for a send to a node that takes no board settings. */
  boardSettings: BoardSettings | null;
  outcome: NodeConfigurationOutcome;
  reason: string | null;
  refusedPins: RefusedPin[];
  sentAt: string;
  answeredAt: string | null;
}

/** How long the node holds its relays with no controller, before each goes to its cut-off level. */
export interface NodeDeadMan {
  /** What a person chose here, sent or not; null for the agent's default. */
  chosenS: number | null;
  /** What the node's hello last reported it runs; null from an agent older than contract 1.7. */
  runningS: number | null;
  /** False for a node that takes no settings from the leader, or is older than contract 1.7. */
  isSettable: boolean;
}

export interface NodeConfigurationSummary {
  /** False for a node configured on the node itself, or whose agent cannot take settings, as a MicroPython one cannot. */
  takesConfig: boolean;
  /** The revision the node's hello last reported; null when it runs none of the leader's. */
  runningRevision: number | null;
  /** Why the node could not apply its saved settings at start, as it last reported. */
  settingsProblem: string | null;
  sensor: NodeConfigSensor;
  lines: NodeConfigurationLine[];
  deadMan: NodeDeadMan;
  /** Null for a node that takes no board settings. */
  boardSettings: BoardSettings | null;
  /** Levels the boot file was last given and the node can no longer change, as after a roll back; empty otherwise. */
  strandedBootLevels: BootLevel[];
  /** Why the configuration cannot be sent now; null when it can. */
  cannotSendBecause: string | null;
  lastSend: NodeConfigurationSend | null;
  /** The send the node's hello names by its id and revision; null while it runs none of this server's. */
  runningSend: NodeConfigurationSend | null;
  /** The node runs the configuration this server sent, by its id, and nothing has changed since. */
  isUpToDate: boolean;
}

/** The settings the operator confirmed, so the server never sends one they did not see. */
export interface NodeConfigurationRequest {
  sensor: NodeConfigSensor;
  lines: NodeConfigLine[];
  /** Null, or absent from a page older than the dead-man, sends none. */
  deadManS?: number | null;
  boardSettings?: BoardSettings | null;
}

export const NO_CONFIGURATION_SUMMARY: NodeConfigurationSummary = {
  takesConfig: false,
  runningRevision: null,
  settingsProblem: null,
  sensor: NO_SENSOR,
  lines: [],
  deadMan: { chosenS: null, runningS: null, isSettable: false },
  boardSettings: null,
  strandedBootLevels: [],
  cannotSendBecause: null,
  lastSend: null,
  runningSend: null,
  isUpToDate: false,
};

export function isHeaderPin(pin: number): boolean {
  return (
    Number.isInteger(pin) &&
    pin >= LOWEST_HEADER_PIN &&
    pin <= HIGHEST_HEADER_PIN
  );
}

/** The level the line rests at while cut off, from whether the load should run then. */
export function findFailsafeLevel(
  onLevel: GpioLevel,
  isOnWhenCutOff: boolean | null,
): GpioLevel | null {
  if (isOnWhenCutOff === null) return null;
  if (isOnWhenCutOff) return onLevel;
  return onLevel === 1 ? 0 : 1;
}

/** The same settings written in another order, or the same lines listed in another order, are the same. */
export function isSameConfiguration(
  first: NodeConfigurationRequest,
  second: NodeConfigurationRequest,
): boolean {
  return (
    isSameSensorSettings(first.sensor, second.sensor) &&
    describeLines(first.lines) === describeLines(second.lines) &&
    (first.deadManS ?? null) === (second.deadManS ?? null) &&
    isSameBoardSettings(first.boardSettings, second.boardSettings)
  );
}

/** One saved for a node that has since gone back to an older agent is left out. */
export function findSendableDeadMan(deadMan: NodeDeadMan): number | null {
  return deadMan.isSettable ? deadMan.chosenS : null;
}

/** Takes an unknown value, since it arrives as JSON. */
export function describeDeadManProblem(deadManS: unknown): string | null {
  const isAllowed =
    typeof deadManS === 'number' &&
    Number.isInteger(deadManS) &&
    isBetween(deadManS, MIN_DEAD_MAN_S, MAX_DEAD_MAN_S);
  if (isAllowed) return null;
  return `deadManS must be a whole number of seconds from ${MIN_DEAD_MAN_S} to ${MAX_DEAD_MAN_S}`;
}

export function isSameSensorSettings(
  first: NodeConfigSensor,
  second: NodeConfigSensor,
): boolean {
  return (
    JSON.stringify(sortKeysDeeply(first)) ===
    JSON.stringify(sortKeysDeeply(second))
  );
}

function sortKeysDeeply(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeeply);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [
        key,
        sortKeysDeeply((value as Record<string, unknown>)[key]),
      ]),
  );
}

function describeLines(lines: readonly NodeConfigLine[]): string {
  return JSON.stringify(
    [...lines]
      .sort((first, second) => first.pin - second.pin)
      .map((line) => [line.pin, line.failsafe]),
  );
}

export const SETTABLE_SENSOR_KINDS: readonly NodeConfigSensor['kind'][] = [
  'none',
  'scd4x',
  'ds18b20',
  'simulated',
];
/** The agent's main loop ticks at the sample interval, and checks its dead-man on that tick. */
export const MIN_SAMPLE_INTERVAL_S = 5;
export const MAX_SAMPLE_INTERVAL_S = 15;
export const MAX_TEMPERATURE_OFFSET_C = 20;
export const LOWEST_ALTITUDE_M = -500;
export const HIGHEST_ALTITUDE_M = 9000;
const SENSOR_ID = /^[A-Za-z0-9_.-]+$/;
const SENSOR_FIELDS = [
  'kind',
  'sensorId',
  'sampleIntervalS',
  'temperatureOffsetC',
  'altitudeM',
  'probes',
];
const NUMBER_FIELDS = ['sampleIntervalS', 'temperatureOffsetC', 'altitudeM'];
const PROBE_FIELDS = ['rom', 'sensorId'];
const DS18B20_ROM = /^28-[0-9a-f]{12}$/;

/** The agent's own fields and limits; only whether its sensor is simulated is left for the node to judge. */
export function describeSensorSettingsProblem(
  sensor: NodeConfigSensor,
): string | null {
  const shapeProblem = describeShapeProblem(sensor);
  if (shapeProblem) return shapeProblem;
  if (!SETTABLE_SENSOR_KINDS.includes(sensor.kind)) {
    return `sensor kind must be one of ${SETTABLE_SENSOR_KINDS.join(', ')}`;
  }
  if (sensor.sensorId !== undefined && !SENSOR_ID.test(sensor.sensorId)) {
    return 'sensorId must be letters, digits, "_", "." or "-"';
  }
  if (
    sensor.sampleIntervalS !== undefined &&
    !isBetween(
      sensor.sampleIntervalS,
      MIN_SAMPLE_INTERVAL_S,
      MAX_SAMPLE_INTERVAL_S,
    )
  ) {
    return `sampleIntervalS must be from ${MIN_SAMPLE_INTERVAL_S} to ${MAX_SAMPLE_INTERVAL_S} s`;
  }
  if (
    sensor.temperatureOffsetC !== undefined &&
    !isBetween(
      sensor.temperatureOffsetC,
      -MAX_TEMPERATURE_OFFSET_C,
      MAX_TEMPERATURE_OFFSET_C,
    )
  ) {
    return `temperatureOffsetC must be within ${MAX_TEMPERATURE_OFFSET_C} °C of zero`;
  }
  if (
    sensor.altitudeM !== undefined &&
    !(
      Number.isInteger(sensor.altitudeM) &&
      isBetween(sensor.altitudeM, LOWEST_ALTITUDE_M, HIGHEST_ALTITUDE_M)
    )
  ) {
    return `altitudeM must be a whole number from ${LOWEST_ALTITUDE_M} to ${HIGHEST_ALTITUDE_M} m`;
  }
  return describeProbesProblem(sensor);
}

// The body arrives as JSON, so its types are checked here rather than trusted.
function describeShapeProblem(sensor: unknown): string | null {
  if (!isPlainObject(sensor)) return 'sensor settings must be an object';
  const unknownField = findUnknownField(sensor, SENSOR_FIELDS);
  if (unknownField) return `sensor has an unknown field: ${unknownField}`;
  if (
    sensor['sensorId'] !== undefined &&
    typeof sensor['sensorId'] !== 'string'
  ) {
    return 'sensorId must be text';
  }
  const badNumber = NUMBER_FIELDS.find(
    (field) => sensor[field] !== undefined && typeof sensor[field] !== 'number',
  );
  if (badNumber) return `${badNumber} must be a number`;
  return describeProbeShapeProblem(sensor['probes']);
}

function describeProbeShapeProblem(probes: unknown): string | null {
  if (probes === undefined) return null;
  if (!Array.isArray(probes)) return 'probes must be a list';
  for (const probe of probes) {
    if (!isPlainObject(probe)) return 'each probe must be an object';
    const unknownField = findUnknownField(probe, PROBE_FIELDS);
    if (unknownField) return `probe has an unknown field: ${unknownField}`;
    if (
      typeof probe['rom'] !== 'string' ||
      typeof probe['sensorId'] !== 'string'
    ) {
      return 'each probe needs a rom and a sensorId as text';
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findUnknownField(
  value: Record<string, unknown>,
  knownFields: readonly string[],
): string | undefined {
  return Object.keys(value).find((field) => !knownFields.includes(field));
}

function describeProbesProblem(sensor: NodeConfigSensor): string | null {
  const probes = sensor.probes ?? [];
  if (sensor.kind !== 'ds18b20') {
    return probes.length > 0 ? 'probes are only read for a DS18B20' : null;
  }
  if (probes.length === 0) return 'a DS18B20 needs at least one probe';
  const badProbe = probes.find(
    (probe) => !DS18B20_ROM.test(probe.rom) || !SENSOR_ID.test(probe.sensorId),
  );
  if (badProbe) {
    return `probe ${badProbe.rom} needs a rom such as 28-0123456789ab and a sensorId`;
  }
  return describeRepeatedProbeField(probes);
}

// A repeated rom publishes one probe twice; a repeated sensorId merges two probes into one sensor.
function describeRepeatedProbeField(
  probes: NonNullable<NodeConfigSensor['probes']>,
): string | null {
  for (const field of ['rom', 'sensorId'] as const) {
    const values = probes.map((probe) => probe[field]);
    const repeated = values.find(
      (value, index) => values.indexOf(value) !== index,
    );
    if (repeated) return `probes repeat a ${field}: ${repeated}`;
  }
  return null;
}

function isBetween(value: number, lowest: number, highest: number): boolean {
  return Number.isFinite(value) && value >= lowest && value <= highest;
}
