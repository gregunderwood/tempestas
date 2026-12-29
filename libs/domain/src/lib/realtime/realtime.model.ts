import type { WaitingBoxesChanged } from '../boxes/box-join.model';
import type { Device, DeviceRole } from '../devices/device.model';
import type { EnvironmentName } from '../environment/environment.model';
import type { Node } from '../nodes/node.model';
import type { Reading } from '../readings/reading.model';
import type { CalibrationsChanged } from '../readings/calibration.model';
import type { ReleaseStatus } from '../system/release-status.model';
import type { Zone } from '../zones/zone.model';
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
  zoneState: 'zone:state',
  environment: 'site:environment',
  calibrationChanged: 'calibration:changed',
  waitingBoxesChanged: 'boxes:waiting',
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

/** Why a role is running on its stale policy: its sensors went quiet, or the zone has none for it. */
export type StaleCause = 'sensors-quiet' | 'no-sensor';

/** A role a zone is running on its stale policy rather than its rule. */
export interface StaleControl {
  zoneSlug: string;
  zoneName: string;
  role: DeviceRole;
  cause: StaleCause;
  /** `noop` is the hold policy: each device keeps whatever state it was in. */
  desired: DesiredState;
  devices: StaleControlDevice[];
}

/** What the burner checks watch: CO2 by day, temperature by night. */
export type RisingMetric = 'co2' | 'temperature';

/** A role its zone's leader turned off, whose zone keeps rising as if it still ran. */
export interface StuckOnControl {
  zoneSlug: string;
  zoneName: string;
  role: DeviceRole;
  /** When the last of the role's devices was turned off. */
  turnedOffAt: string;
  metric: RisingMetric;
  /** How far the metric rose over the check's window, in ppm or degrees C. */
  risenBy: number;
}

/** A role its zone's leader has kept on for a long window, while its zone has not risen as a lit burner would. */
export interface NoProgressControl {
  zoneSlug: string;
  zoneName: string;
  role: DeviceRole;
  /** When the role's run began: the earliest on command among its devices still on. */
  turnedOnAt: string;
  metric: RisingMetric;
  /** How far the metric's trend rose over the check's window, in ppm or degrees C; negative when it fell. */
  risenBy: number;
}

/** Feeds the stale banner, which the safety design relies on a human noticing. */
export interface SystemStatus {
  at: string;
  /** True when any role runs on its stale policy, whether its sensors went quiet or it has none. */
  sensorStale: boolean;
  staleRoles: DeviceRole[];
  /** The union across zones of the owned roles with no candidate sensor. */
  rolesWithNoSensor: DeviceRole[];
  quietSensors: QuietSensor[];
  staleControls: StaleControl[];
  /** Alarms only: the leader commands nothing because of them. */
  stuckOnControls: StuckOnControl[];
  /** Alarms only, as stuckOnControls are. */
  noProgressControls: NoProgressControl[];
  nodesOnline: number;
  nodesTotal: number;
  /** Announced, waiting for a human to admit them. */
  nodesPending: number;
  /** False on a follower, which runs no rules and switches nothing. */
  isLeading: boolean;
  lastEvaluationAt: string | null;
  /** Null until the server has first read its apt source. */
  release: ReleaseStatus | null;
  /** Server clock as this copy left, replay included, so a browser can measure its own skew. */
  sentAt: string;
}

/** Sent to every browser as it connects, so a virtual environment's pages can say which they are. */
export interface EnvironmentNotice {
  environment: EnvironmentName;
  /** Its sensors report a recording, so no reading answers its relays. */
  isReplay: boolean;
}

/** What the rules cycle publishes; the gateway adds the release status and the time it left. */
export type UnsentSystemStatus = Omit<SystemStatus, 'sentAt' | 'release'>;

export interface RealtimePayloads {
  [REALTIME_EVENTS.readingLatest]: Reading;
  [REALTIME_EVENTS.deviceState]: Device;
  [REALTIME_EVENTS.systemStatus]: SystemStatus;
  [REALTIME_EVENTS.rulesCycle]: RulesCycle;
  [REALTIME_EVENTS.nodeState]: Node;
  [REALTIME_EVENTS.zoneState]: Zone;
  [REALTIME_EVENTS.environment]: EnvironmentNotice;
  [REALTIME_EVENTS.calibrationChanged]: CalibrationsChanged;
  [REALTIME_EVENTS.waitingBoxesChanged]: WaitingBoxesChanged;
}
