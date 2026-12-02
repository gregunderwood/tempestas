import {
  NodeConfigurationOutcome,
  isSameSensorSettings,
  type GpioLevel,
  type NodeConfigLine,
  type NodeConfigSensor,
  type NodeConfigurationLine,
  type NodeConfigurationRequest,
  type NodeConfigurationSummary,
} from '@tempestas/domain';

export enum LineChangeKind {
  Claims = 'claims',
  Changes = 'changes',
  Keeps = 'keeps',
  Releases = 'releases',
}

export interface LineChange {
  kind: LineChangeKind;
  pin: number;
  deviceName: string | null;
  failsafe: GpioLevel | null;
  previousFailsafe: GpioLevel | null;
  isOnWhenCutOff: boolean | null;
}

export const SEND_OUTCOME_LABELS: Record<NodeConfigurationOutcome, string> = {
  [NodeConfigurationOutcome.Sent]: 'waiting for an answer',
  [NodeConfigurationOutcome.Accepted]: 'accepted',
  [NodeConfigurationOutcome.Refused]: 'refused',
  [NodeConfigurationOutcome.NoAnswer]: 'no answer',
};

const SENSOR_KIND_LABELS: Record<NodeConfigSensor['kind'], string> = {
  none: 'No sensor',
  scd4x: 'SCD4x',
  ds18b20: 'DS18B20 probes',
  simulated: 'Simulated sensor',
};

const LEVEL_NAMES: Record<GpioLevel, string> = { 0: 'low', 1: 'high' };

const FIRST_PULLED_DOWN_PIN = 9;

/** Exactly what the card shows, so the server can refuse a send of anything else. */
export function buildConfigurationRequest(
  summary: NodeConfigurationSummary,
): NodeConfigurationRequest {
  return {
    sensor: summary.sensor,
    lines: summary.lines.flatMap((line) =>
      line.failsafe === null
        ? []
        : [{ pin: line.pin, failsafe: line.failsafe }],
    ),
  };
}

/** Each line against the send the node runs; with none, every line is a new claim. */
export function listLineChanges(
  summary: NodeConfigurationSummary,
): LineChange[] {
  const runningLines = summary.runningSend?.lines ?? [];
  const intended = summary.lines.map((line) =>
    compareWithRunning(line, runningLines),
  );
  const intendedPins = new Set(summary.lines.map((line) => line.pin));
  const released = runningLines
    .filter((line) => !intendedPins.has(line.pin))
    .map(buildRelease);
  return [...intended, ...released].sort(
    (first, second) => first.pin - second.pin,
  );
}

export function hasSensorChanged(summary: NodeConfigurationSummary): boolean {
  if (!summary.runningSend) return true;
  return !isSameSensorSettings(summary.sensor, summary.runningSend.sensor);
}

export function describeLineChange(change: LineChange): string {
  const subject = change.deviceName
    ? `pin ${change.pin} (${change.deviceName})`
    : `pin ${change.pin}`;
  switch (change.kind) {
    case LineChangeKind.Claims:
      return `Claims ${subject}: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}.`;
    case LineChangeKind.Changes:
      return `Changes ${subject}: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}, instead of held ${describeLevel(change.previousFailsafe)}.`;
    case LineChangeKind.Keeps:
      return `Keeps ${subject} as it is.`;
    case LineChangeKind.Releases:
      return `Releases ${subject}, which no device names now.`;
  }
}

export function describeLineFailsafe(line: NodeConfigurationLine): string {
  return describeCutOff(line.isOnWhenCutOff, line.failsafe);
}

export function describeSensor(sensor: NodeConfigSensor): string {
  const details = [
    sensor.sensorId,
    sensor.sampleIntervalS === undefined
      ? undefined
      : `every ${sensor.sampleIntervalS} s`,
    sensor.temperatureOffsetC === undefined
      ? undefined
      : `offset ${sensor.temperatureOffsetC} °C`,
    sensor.altitudeM === undefined
      ? undefined
      : `altitude ${sensor.altitudeM} m`,
    ...(sensor.probes ?? []).map(
      (probe) => `${probe.sensorId} on ${probe.rom}`,
    ),
  ].filter((detail): detail is string => detail !== undefined);
  const label = SENSOR_KIND_LABELS[sensor.kind];
  return details.length === 0 ? label : `${label}: ${details.join(', ')}`;
}

/** Active-low on a pin the BCM2711 pulls down at power-on, so the relay runs until the agent claims it. */
export function listRunsWhileUnclaimedNames(
  summary: NodeConfigurationSummary,
): string[] {
  return summary.lines
    .filter((line) => line.onLevel === 0 && line.pin >= FIRST_PULLED_DOWN_PIN)
    .map((line) => line.deviceName);
}

export function describeStanding(summary: NodeConfigurationSummary): string {
  if (!summary.takesConfig) return 'Set on the node itself';
  if (summary.isUpToDate) {
    return `Runs revision ${summary.runningRevision}, up to date`;
  }
  if (summary.runningSend) {
    return `Runs revision ${summary.runningRevision}; changed since`;
  }
  if (summary.runningRevision !== null) {
    return `Runs revision ${summary.runningRevision}, not one this server sent`;
  }
  return 'Runs no settings from this server';
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function compareWithRunning(
  line: NodeConfigurationLine,
  runningLines: readonly NodeConfigLine[],
): LineChange {
  const running = runningLines.find(
    (runningLine) => runningLine.pin === line.pin,
  );
  return {
    kind: findChangeKind(line.failsafe, running),
    pin: line.pin,
    deviceName: line.deviceName,
    failsafe: line.failsafe,
    previousFailsafe: running?.failsafe ?? null,
    isOnWhenCutOff: line.isOnWhenCutOff,
  };
}

function findChangeKind(
  failsafe: GpioLevel | null,
  running: NodeConfigLine | undefined,
): LineChangeKind {
  if (!running) return LineChangeKind.Claims;
  return running.failsafe === failsafe
    ? LineChangeKind.Keeps
    : LineChangeKind.Changes;
}

function buildRelease(line: NodeConfigLine): LineChange {
  return {
    kind: LineChangeKind.Releases,
    pin: line.pin,
    deviceName: null,
    failsafe: null,
    previousFailsafe: line.failsafe,
    isOnWhenCutOff: null,
  };
}

function describeCutOff(
  isOnWhenCutOff: boolean | null,
  failsafe: GpioLevel | null,
): string {
  if (isOnWhenCutOff === null || failsafe === null) {
    return 'cut-off choice not made';
  }
  const state = isOnWhenCutOff ? 'on' : 'off';
  return `${state} while cut off, held ${describeLevel(failsafe)}`;
}

function describeLevel(level: GpioLevel | null): string {
  return level === null ? 'unknown' : LEVEL_NAMES[level];
}
