import {
  buildSensorKey,
  type DesiredState,
  type QuietSensor,
  type StaleControl,
  type SystemStatus,
} from '@tempestas/domain';
import { formatDuration } from '../../features/zones/zone-words';
import { SECONDS_PER_MINUTE, secondsSince } from '../time';

export interface QuietSensorLine {
  key: string;
  nodeId: string;
  sensorId: string;
  lastReadingAt: string;
  quietFor: string;
}

export interface StaleZoneLine {
  zoneSlug: string;
  zoneName: string;
  actions: string[];
}

export interface QuietSensorSummary {
  quietSensors: QuietSensorLine[];
  staleZones: StaleZoneLine[];
  headline: string;
  /** Changes whenever what the banner says changes, so a dismissal never outlives its news. */
  signature: string;
}

const ACTION_WORDS: Record<DesiredState, string> = {
  on: 'turned ON',
  off: 'turned off',
  noop: 'held as it was',
};

export function summarizeQuietSensors(
  status: SystemStatus | null,
): QuietSensorSummary | null {
  if (status === null || !hasAnythingQuiet(status)) return null;
  const now = Date.parse(status.at);
  const quietSensors = status.quietSensors.map((sensor) =>
    describeQuietSensor(sensor, now),
  );
  const staleZones = groupByZone(status.staleControls);
  return {
    quietSensors,
    staleZones,
    headline: buildHeadline(quietSensors, staleZones),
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
    quietFor: describeQuietFor(secondsSince(sensor.lastReadingAt, now)),
  };
}

// Whole minutes: a banner that ticks through seconds reads as a countdown.
function describeQuietFor(seconds: number): string {
  if (seconds < SECONDS_PER_MINUTE) return formatDuration(seconds);
  return formatDuration(
    Math.floor(seconds / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE,
  );
}

function groupByZone(controls: readonly StaleControl[]): StaleZoneLine[] {
  const zones = new Map<string, StaleZoneLine>();
  for (const control of controls) {
    const zone = zones.get(control.zoneSlug) ?? {
      zoneSlug: control.zoneSlug,
      zoneName: control.zoneName,
      actions: [],
    };
    zone.actions.push(...describeActions(control));
    zones.set(control.zoneSlug, zone);
  }
  return [...zones.values()];
}

function describeActions(control: StaleControl): string[] {
  const action = ACTION_WORDS[control.desired];
  return control.devices.map((device) => `${device.deviceName} ${action}`);
}

function buildHeadline(
  quietSensors: readonly QuietSensorLine[],
  staleZones: readonly StaleZoneLine[],
): string {
  const sensorCount = describeSensorCount(quietSensors.length);
  const actions = staleZones.map(
    (zone) => `${zone.zoneName}: ${zone.actions.join(', ')}`,
  );
  return [sensorCount, ...actions].filter(Boolean).join(' · ');
}

function describeSensorCount(count: number): string {
  if (count === 0) return 'Sensors have gone quiet';
  return count === 1 ? '1 sensor quiet' : `${count} sensors quiet`;
}

function buildSignature(status: SystemStatus): string {
  const sensorKeys = status.quietSensors.map(buildSensorKey).sort();
  const controls = status.staleControls
    .map((control) => `${control.zoneSlug}:${control.role}:${control.desired}`)
    .sort();
  return JSON.stringify([sensorKeys, controls]);
}
