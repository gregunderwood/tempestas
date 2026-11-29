import type { DeviceRole } from '../devices/device.model';
import type { NodeId } from '../nodes/node.model';
import type { StalePolicy } from '../zones/zone.model';

export const NODE_HEALTH_DEFAULT_DAYS = 30;
export const NODE_HEALTH_MAX_DAYS = 90;
/** A silence longer than this is a gap, whatever the node's sample interval. */
export const NODE_HEALTH_GAP_MINUTES = 5;

export interface NodeHealthQuery {
  /** Days back from now. */
  days?: number;
}

export interface ReadingGap {
  /** The last reading before the silence. */
  from: string;
  /** The first reading after it, or now while the node is still silent. */
  to: string;
  minutes: number;
  isOngoing: boolean;
}

export interface NodeReboot {
  /** The first reading under the new boot id. */
  at: string;
}

/** An update the server ran and the node came back healthy from. */
export interface AgentVersionChange {
  fromVersion: string | null;
  toVersion: string;
  isRollBack: boolean;
  at: string;
}

export interface NodeHealth {
  nodeId: NodeId;
  nodeName: string;
  timezone: string;
  /** False for a node with no sensors, which has no readings to find gaps or reboots in. */
  hasSensors: boolean;
  /** Null when the node sent no reading in the whole period. */
  firstReadingAt: string | null;
  /** Newest first. */
  gaps: ReadingGap[];
  /** Newest first. */
  reboots: NodeReboot[];
  /** Newest first. */
  versionChanges: AgentVersionChange[];
}

/** A stretch the rules ran a role on its `onStale` policy because its sensors were stale. */
export interface StaleSensorPeriod {
  role: DeviceRole;
  policy: StalePolicy;
  startedAt: string;
  /** Null while the sensors are still stale. */
  endedAt: string | null;
}

export interface ZoneStaleSensorPeriods {
  zoneId: string;
  zoneName: string;
  timezone: string;
  /** Newest first. */
  periods: StaleSensorPeriod[];
}

export interface NodeHealthReport {
  days: number;
  generatedAt: string;
  /** Admitted nodes only: a pending node's readings are discarded. */
  nodes: NodeHealth[];
  /** Every zone, with the stale-sensor periods that overlap the report's days. */
  zones: ZoneStaleSensorPeriods[];
}
