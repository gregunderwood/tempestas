import {
  buildSensorKey,
  type DesiredState,
  type QuietSensor,
  type StaleControl,
  type StaleControlDevice,
  type SystemStatus,
} from '@tempestas/domain';
import { formatDuration, labelRole } from '../../features/zones/zone-words';
import { SECONDS_PER_MINUTE, secondsSince } from '../time';
import { describeQuietReason } from './refusal-words';

export interface QuietSensorLine {
  key: string;
  nodeId: string;
  sensorId: string;
  /** Null when nothing came in the last day and only the node's reason lists it. */
  lastReadingAt: string | null;
  quietFor: string | null;
  /** Why the node says it has no reading, in words; null while it says nothing. */
  reason: string | null;
}

export interface QuietSensorSummary {
  /** Changes only with the news, never with the clock, so it is safe in a live region. */
  headline: string;
  quietSensors: QuietSensorLine[];
  hasRulesStillCovered: boolean;
  /** Changes whenever what the banner says changes, so a hide never outlives its news. */
  signature: string;
}

type DeviceOutcome = StaleControlDevice['outcome'];

const DRIVEN_STATE_WORDS: Record<Exclude<DesiredState, 'noop'>, string> = {
  on: 'ON',
  off: 'off',
};

const OUTCOME_WORDS: Record<
  NonNullable<DeviceOutcome>,
  (state: string) => string
> = {
  applied: (state) => `turned ${state}`,
  'already-in-state': (state) => `turned ${state}`,
  failed: (state) => `could not be turned ${state}`,
  cooldown: (state) => `waiting out its cooldown before turning ${state}`,
  'rules-disabled': (state) => `under manual control, not turned ${state}`,
};

export function summarizeQuietSensors(
  status: SystemStatus | null,
): QuietSensorSummary | null {
  if (status === null || !hasAnythingQuiet(status)) return null;
  const now = Date.parse(status.at);
  return {
    headline: buildHeadline(status),
    quietSensors: status.quietSensors.map((sensor) =>
      describeQuietSensor(sensor, now),
    ),
    hasRulesStillCovered: !status.sensorStale && status.isLeading,
    signature: buildSignature(status),
  };
}

function hasAnythingQuiet(status: SystemStatus): boolean {
  return status.sensorStale || status.quietSensors.length > 0;
}

function describeQuietSensor(
  sensor: QuietSensor,
  now: number,
): QuietSensorLine {
  return {
    key: buildSensorKey(sensor),
    nodeId: sensor.nodeId,
    sensorId: sensor.sensorId,
    lastReadingAt: sensor.lastReadingAt,
    quietFor:
      sensor.lastReadingAt === null
        ? null
        : describeQuietFor(secondsSince(sensor.lastReadingAt, now)),
    reason: describeQuietReason(sensor),
  };
}

// Whole minutes: a banner that ticks through seconds reads as a countdown.
function describeQuietFor(seconds: number): string {
  if (seconds < SECONDS_PER_MINUTE) return formatDuration(seconds);
  return formatDuration(
    Math.floor(seconds / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE,
  );
}

function buildHeadline(status: SystemStatus): string {
  const quietControls = status.staleControls.filter(
    (control) => control.cause === 'sensors-quiet',
  );
  const noSensorControls = status.staleControls.filter(
    (control) => control.cause === 'no-sensor',
  );
  const zoneActions = describeZoneActions(quietControls);
  const staleRolesWithoutDevices =
    zoneActions.length === 0 && status.staleRoles.length > 0
      ? [`stale: ${status.staleRoles.join(', ')}`]
      : [];
  const rolesWithNoSensorWithoutDevices =
    noSensorControls.length === 0 && status.rolesWithNoSensor.length > 0
      ? [`no sensor for: ${status.rolesWithNoSensor.join(', ')}`]
      : [];
  return [
    ...describeSensorCount(status),
    ...zoneActions,
    ...staleRolesWithoutDevices,
    ...describeNoSensorActions(noSensorControls),
    ...rolesWithNoSensorWithoutDevices,
  ].join(' · ');
}

function describeSensorCount(status: SystemStatus): string[] {
  const count = status.quietSensors.length;
  if (count === 1) return ['1 sensor quiet'];
  if (count > 1) return [`${count} sensors quiet`];
  return isOnlyMissingSensors(status) ? [] : ['Sensors have gone quiet'];
}

// "Sensors have gone quiet" would send someone to look at a node, when the zone has none to look at.
function isOnlyMissingSensors(status: SystemStatus): boolean {
  return status.staleRoles.length === 0 && status.rolesWithNoSensor.length > 0;
}

function describeNoSensorActions(controls: readonly StaleControl[]): string[] {
  return controls.map((control) => {
    const actions = control.devices.map((device) =>
      describeDevice(control, device),
    );
    const role = labelRole(control.role).toLowerCase();
    return `No sensor for ${role} in ${control.zoneName}: ${actions.join(', ')}`;
  });
}

function describeZoneActions(controls: readonly StaleControl[]): string[] {
  const actionsByZone = new Map<string, string[]>();
  for (const control of controls) {
    const actions = actionsByZone.get(control.zoneName) ?? [];
    actions.push(
      ...control.devices.map((device) => describeDevice(control, device)),
    );
    actionsByZone.set(control.zoneName, actions);
  }
  return [...actionsByZone].map(
    ([zoneName, actions]) => `${zoneName}: ${actions.join(', ')}`,
  );
}

function describeDevice(
  control: StaleControl,
  device: StaleControlDevice,
): string {
  if (control.desired === 'noop') return `${device.deviceName} held as it was`;
  const state = DRIVEN_STATE_WORDS[control.desired];
  return `${device.deviceName} ${describeOutcome(device.outcome, state)}`;
}

function describeOutcome(outcome: DeviceOutcome, state: string): string {
  return outcome === null ? `turned ${state}` : OUTCOME_WORDS[outcome](state);
}

// lastReadingAt moves with each new outage, and turns null once when an outage outlasts the day.
function buildSignature(status: SystemStatus): string {
  const sensors = status.quietSensors
    .map(
      (sensor) =>
        `${buildSensorKey(sensor)}@${sensor.lastReadingAt}:${hasReason(sensor)}`,
    )
    .sort();
  const devices = status.staleControls
    .flatMap((control) =>
      control.devices.map(
        (device) =>
          `${control.zoneSlug}:${device.deviceId}:${describeDevice(control, device)}`,
      ),
    )
    .sort();
  return JSON.stringify([
    sensors,
    devices,
    status.staleRoles,
    status.rolesWithNoSensor,
  ]);
}

// Its arrival is news, its wording is not: a marginal bus can flip between two reasons every cycle.
function hasReason(sensor: QuietSensor): boolean {
  return sensor.reason !== undefined;
}
