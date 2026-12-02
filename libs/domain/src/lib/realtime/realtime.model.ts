import type { Device, DeviceRole } from '../devices/device.model';
import type { EnvironmentName } from '../environment/environment.model';
import type { Node } from '../nodes/node.model';
import type { Reading } from '../readings/reading.model';
import type {
  DesiredState,
  DeviceDispatch,
  RulesCycle,
} from '../rules/rules.model';

export const REALTIME_EVENTS = {
  readingLatest: 'reading:latest',
  deviceState: 'device:state',
  systemStatus: 'system:status',
  rulesCycle: 'rules:cycle',
  nodeState: 'node:state',
  environment: 'site:environment',
} as const;

export type RealtimeEvent =
  (typeof REALTIME_EVENTS)[keyof typeof REALTIME_EVENTS];

/** A sensor on an admitted node that has stopped reporting, while it is remembered or its node says why. */
export interface QuietSensor {
  nodeId: string;
  sensorId: string;
  /** Null when nothing is remembered from the last day and only the node's reason lists it. */
  lastReadingAt: string | null;
  /** Why the node says it has no reading, such as `PROBE_MISSING`, while it keeps saying so. */
  reason?: string;
}

export interface StaleControlDevice {
  deviceId: string;
  deviceName: string;
  /** What driving it came to; null on a hold, which drives nothing. */
  outcome: DeviceDispatch['outcome'] | null;
}

/** A role a zone is running on its stale policy rather than its rule. */
export interface StaleControl {
  zoneSlug: string;
  zoneName: string;
  role: DeviceRole;
  /** `noop` is the hold policy: each device keeps whatever state it was in. */
  desired: DesiredState;
  devices: StaleControlDevice[];
}

/** Feeds the stale banner, which the safety design relies on a human noticing. */
export interface SystemStatus {
  at: string;
  sensorStale: boolean;
  staleRoles: DeviceRole[];
  quietSensors: QuietSensor[];
  staleControls: StaleControl[];
  nodesOnline: number;
  nodesTotal: number;
  /** Announced, waiting for a human to admit them. */
  nodesPending: number;
  /** False on a follower, which runs no rules and switches nothing. */
  isLeading: boolean;
  lastEvaluationAt: string | null;
  /** Server clock as this copy left, replay included, so a browser can measure its own skew. */
  sentAt: string;
}

/** Sent to every browser as it connects, so a virtual environment's pages can say which they are. */
export interface EnvironmentNotice {
  environment: EnvironmentName;
  /** Its sensors report a recording, so no reading answers its relays. */
  isReplay: boolean;
}

export type UnsentSystemStatus = Omit<SystemStatus, 'sentAt'>;

export interface RealtimePayloads {
  [REALTIME_EVENTS.readingLatest]: Reading;
  [REALTIME_EVENTS.deviceState]: Device;
  [REALTIME_EVENTS.systemStatus]: SystemStatus;
  [REALTIME_EVENTS.rulesCycle]: RulesCycle;
  [REALTIME_EVENTS.nodeState]: Node;
  [REALTIME_EVENTS.environment]: EnvironmentNotice;
}
