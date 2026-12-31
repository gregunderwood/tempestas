import {
  NodeConfigurationOutcome,
  findSendableDeadMan,
  isSameSensorSettings,
  type BoardReport,
  type Device,
  type GpioLevel,
  type NodeConfigSensor,
  type NodeConfigurationLine,
  type NodeConfigurationRequest,
  type NodeConfigurationSummary,
} from '@tempestas/domain';
import { isBootLevelInPlace } from './node-board-view';
import { findPowerOnLevel } from './power-on-level';

export enum LineChangeKind {
  Claims = 'claims',
  Changes = 'changes',
  Keeps = 'keeps',
  Reclaims = 'reclaims',
  Releases = 'releases',
}

interface HeldLine {
  pin: number;
  failsafe: GpioLevel | null;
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

const POLARITY_NAMES: Record<GpioLevel, string> = {
  0: 'active-low',
  1: 'active-high',
};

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
    deadManS: findSendableDeadMan(summary.deadMan),
    boardSettings: summary.boardSettings,
  };
}

/** Without this server's send, the pins the node's hello lists stand in, at levels not known here. */
export function listLineChanges(
  summary: NodeConfigurationSummary,
  heldPins: readonly number[],
): LineChange[] {
  const runningLines: HeldLine[] =
    summary.runningSend?.lines ??
    heldPins.map((pin) => ({ pin, failsafe: null }));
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
    ? `BCM ${change.pin} (${change.deviceName})`
    : `BCM ${change.pin}`;
  switch (change.kind) {
    case LineChangeKind.Claims:
      return `Claims ${subject}: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}.`;
    case LineChangeKind.Changes:
      return `Changes ${subject}: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}, instead of held ${describeLevel(change.previousFailsafe)}, which the restart holds it at briefly first.`;
    case LineChangeKind.Keeps:
      return `Keeps ${subject}: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}, as now.`;
    case LineChangeKind.Reclaims:
      return `Claims ${subject} again: ${describeCutOff(change.isOnWhenCutOff, change.failsafe)}; the level it is held at now is not known here.`;
    case LineChangeKind.Releases:
      return `Releases ${subject}, which no device names now. The restart leaves it held ${describeOldCutOffLevel(change.previousFailsafe)} until the board restarts, then ${describeLevel(findPowerOnLevel(change.pin))}, with nothing left to switch it.`;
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

export function describePolarity(line: NodeConfigurationLine): string {
  return POLARITY_NAMES[line.onLevel];
}

/** A pin that rests at its load's on level runs it until claimed, unless the firmware already holds the line. */
export function listRunsWhileUnclaimedNames(
  summary: NodeConfigurationSummary,
  board: BoardReport | null,
): string[] {
  return summary.lines
    .filter((line) => !isBootLevelInPlace(board, line))
    .filter((line) => line.onLevel === findPowerOnLevel(line.pin))
    .map((line) => line.deviceName);
}

export function describeRunsWhileUnclaimed(names: readonly string[]): string {
  if (names.length === 1) {
    return (
      `${names[0]} runs from power-on until the agent claims its pin: ` +
      `the pin rests at its on level until then, unless a firmware gpio= line or an external pull holds it off.`
    );
  }
  return (
    `${joinNames(names)} run from power-on until the agent claims their pins: ` +
    `each pin rests at its on level until then, unless a firmware gpio= line or an external pull holds it off.`
  );
}

export interface RulesOffHolds {
  leftOn: readonly string[];
  leftOff: readonly string[];
}

export function findRulesOffHolds(
  summary: NodeConfigurationSummary,
  devices: readonly Device[],
): RulesOffHolds {
  const rulesOffIds = new Set(
    devices.filter((device) => !device.rulesEnabled).map((device) => device.id),
  );
  const held = summary.lines.filter((line) => rulesOffIds.has(line.deviceId));
  return {
    leftOn: held
      .filter((line) => line.isOnWhenCutOff === true)
      .map((line) => line.deviceName),
    leftOff: held
      .filter((line) => line.isOnWhenCutOff === false)
      .map((line) => line.deviceName),
  };
}

export function describeRulesOffHolds(holds: RulesOffHolds): string {
  const sentences = [
    describeHeld(holds.leftOn, 'on'),
    describeHeld(holds.leftOff, 'off'),
  ].filter((sentence) => sentence !== '');
  return sentences.length === 0
    ? 'A device with rules off is left at its cut-off state until switched.'
    : sentences.join(' ');
}

/** A revision from elsewhere, or lines held on a fallback, mean the levels held now are not known here. */
export function runsSettingsFromElsewhere(
  summary: NodeConfigurationSummary,
  heldPins: readonly number[],
): boolean {
  return (
    summary.runningSend === null &&
    (summary.runningRevision !== null || heldPins.length > 0)
  );
}

export function describeStanding(summary: NodeConfigurationSummary): string {
  if (!summary.takesConfig) return 'Set on the agent itself';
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
  runningLines: readonly HeldLine[],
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
  running: HeldLine | undefined,
): LineChangeKind {
  if (!running) return LineChangeKind.Claims;
  if (running.failsafe === null) return LineChangeKind.Reclaims;
  return running.failsafe === failsafe
    ? LineChangeKind.Keeps
    : LineChangeKind.Changes;
}

function buildRelease(line: HeldLine): LineChange {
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

function describeOldCutOffLevel(level: GpioLevel | null): string {
  if (level === null)
    return 'at its old cut-off level, which is not known here,';
  return `${describeLevel(level)}, its old cut-off level,`;
}

function describeLevel(level: GpioLevel | null): string {
  return level === null ? 'unknown' : LEVEL_NAMES[level];
}

function describeHeld(names: readonly string[], state: 'on' | 'off'): string {
  if (names.length === 0) return '';
  const verb = names.length === 1 ? 'has' : 'have';
  return `${joinNames(names)} ${verb} rules off, so the restart leaves ${names.length === 1 ? 'it' : 'them'} ${state} until switched.`;
}
