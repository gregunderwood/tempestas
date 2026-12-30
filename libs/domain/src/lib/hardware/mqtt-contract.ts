import type { GpioLevel } from '../devices/device.model';
import type { NodeCapabilities, NodeId, NodeKind } from '../nodes/node.model';
import type { BoardReport, BoardSettings } from '../nodes/board-settings.model';
import type { EnvironmentName } from '../environment/environment.model';

export const MQTT_CONTRACT_VERSION = 'v1' as const;

/** Semver for the contract: a major changes it, a minor only adds to it. Agents version as major.minor.patch. */
export const MQTT_CONTRACT_MAJOR = 1;
export const MQTT_CONTRACT_MINOR = 8;
/** The contract that added `update`: a node on an older one never subscribes to it. */
export const UPDATE_COMMAND_CONTRACT = { major: 1, minor: 1 } as const;
/** The contract that added `config`: a node on an older one never subscribes to it. */
export const NODE_CONFIG_CONTRACT = { major: 1, minor: 5 } as const;
/** The contract that added `deadManS` to `config`: an older node ignores it and still answers accepted, so it is never sent one. */
export const DEAD_MAN_CONTRACT = { major: 1, minor: 7 } as const;
/** The contract that added board settings and `reboot`: an older node is sent neither. */
export const BOARD_SETTINGS_CONTRACT = { major: 1, minor: 8 } as const;
export const MQTT_ROOT = `tempestas/${MQTT_CONTRACT_VERSION}` as const;

export interface ContractVersion {
  major: number;
  minor: number;
}

export function isOnContract(
  capabilities: NodeCapabilities,
  contract: ContractVersion,
): boolean {
  if (capabilities.contractVersion !== contract.major) {
    return capabilities.contractVersion > contract.major;
  }
  return (capabilities.contractMinor ?? 0) >= contract.minor;
}

export const mqttTopics = {
  nodeRoot: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}`,
  hello: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/hello`,
  status: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/status`,
  sample: (nodeId: NodeId, sensorId: string) =>
    `${MQTT_ROOT}/node/${nodeId}/sensor/${sensorId}/sample`,
  gpioSet: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/gpio/set`,
  gpioState: (nodeId: NodeId, pin: number) =>
    `${MQTT_ROOT}/node/${nodeId}/gpio/state/${pin}`,
  gpioResult: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/gpio/result`,
  heartbeat: (nodeId: NodeId) =>
    `${MQTT_ROOT}/node/${nodeId}/control/heartbeat`,
  alarm: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/alarm`,
  update: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/update`,
  updateStatus: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/update/status`,
  nodeConfig: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/config`,
  nodeConfigResult: (nodeId: NodeId) =>
    `${MQTT_ROOT}/node/${nodeId}/config/result`,
  reboot: (nodeId: NodeId) => `${MQTT_ROOT}/node/${nodeId}/reboot`,
  allNodes: `${MQTT_ROOT}/node/+/#`,
  serverStatus: `${MQTT_ROOT}/server/status`,
  helloRequest: `${MQTT_ROOT}/server/hello-request`,
} as const;

/** Retained on a virtual environment's broker only, naming it; no production ACL lets anyone write it. Not a node topic. */
export const BROKER_ENVIRONMENT_MARKER_TOPIC = `${MQTT_ROOT}/broker/environment`;
export const BROKER_ENVIRONMENT_MARKER_SCHEMA = 'brokerEnvironment/1';

export interface BrokerEnvironmentPayload {
  schema: string;
  environment: EnvironmentName;
}

/** "name/major": both sides reject an unknown major loudly rather than parse hopefully. */
export const MQTT_SCHEMAS = {
  hello: 'hello/1',
  status: 'status/1',
  sample: 'sample/1',
  gpioSet: 'gpioSet/1',
  gpioState: 'gpioState/1',
  gpioResult: 'gpioResult/1',
  heartbeat: 'heartbeat/1',
  alarm: 'alarm/1',
  update: 'update/1',
  updateStatus: 'updateStatus/1',
  helloRequest: 'helloRequest/1',
  nodeConfig: 'nodeConfig/1',
  nodeConfigResult: 'nodeConfigResult/1',
  reboot: 'reboot/1',
} as const;

/** `"sample/2"` -> `2`. Null when the value is not a schema string at all. */
export function readSchemaMajor(schema: unknown): number | null {
  if (typeof schema !== 'string') {
    return null;
  }
  const [, majorText] = schema.split('/');
  const major = Number(majorText);
  return Number.isInteger(major) ? major : null;
}

export interface MqttEnvelope {
  schema: string;
  node: NodeId;
  ts: string;
  seq?: number;
}

export interface HelloPayload extends MqttEnvelope {
  kind: NodeKind;
  /** Which program, such as `agent-linux`; absent from agents older than contract 1.0. */
  agentName?: string;
  agentVersion: string;
  capabilities: NodeCapabilities;
  /** Changes on every restart, so the server can detect a bounce. */
  bootId: string;
  /** Added in 1.4; absent means production. A server refuses a node whose name is not its own. */
  environment?: EnvironmentName;
  /** Added in 1.5: the revision of the configuration the leader sent, or null when it runs from agent.toml, bare, or saved settings it could not apply (raised as SETTINGS_NOT_APPLIED). */
  configRevision?: number | null;
  /** Added in 1.5: the id of the config command that revision came in, since each leader numbers its own revisions. */
  configId?: string | null;
  /** Added in 1.5: true when the node takes its settings from the leader, as one with no agent.toml does. */
  takesConfig?: boolean;
  /** Added in 1.6: how this agent installs an update; absent from older agents, which take bundles. */
  updatesThrough?: UpdatesThrough;
  /** Added in 1.7: the dead-man the agent runs, wherever it came from; null when it is no finite number of seconds. */
  deadManS?: number | null;
  /** Added in 1.8, from a Linux agent on a real board; found probes and the helper's answers travel here. */
  board?: BoardReport;
}

/** `apt` for an agent installed from the package, `bundle` for one on a release layout, `hand` for neither. */
export enum UpdatesThrough {
  Apt = 'apt',
  Bundle = 'bundle',
  Hand = 'hand',
}

const UPDATE_PATHS = new Set<unknown>(Object.values(UpdatesThrough));

export function isUpdatesThrough(value: unknown): value is UpdatesThrough {
  return UPDATE_PATHS.has(value);
}

export interface HeartbeatPayload extends MqttEnvelope {
  controller: string;
  epoch: number;
  /** Added in 1.2, so an update's health gate passes only once the server took the new release's hello. */
  agentVersion: string | null;
}

/** Added in 1.3: any server may ask every node for a hello without speaking on `server/status`. */
export interface HelloRequestPayload extends MqttEnvelope {
  requestedBy: string;
}

export type AvailabilityState = 'online' | 'offline';

export interface StatusPayload extends MqttEnvelope {
  state: AvailabilityState;
}

export interface Measurement {
  value: number | null;
  valid: boolean;
  unit: string;
  /** Present when valid is false, e.g. 'ZERO_READING'. */
  reason?: string;
}

export interface SamplePayload extends MqttEnvelope {
  sensor: string;
  measurements: {
    co2Ppm: Measurement;
    tempC: Measurement;
    humidityPct: Measurement;
  };
  sensorStatus: {
    ok: boolean;
    consecutiveFailures: number;
    lastSuccessTs: string | null;
  };
}

export interface GpioLine {
  pin: number;
  level: GpioLevel;
  /** Advisory, for logs only. The node attaches no meaning to it. */
  label?: string;
}

export interface GpioSetPayload extends MqttEnvelope {
  id: string;
  issuedBy: string;
  /** Rejected as COMMAND_EXPIRED after this instant. */
  expiresAt: string;
  lines: GpioLine[];
}

export interface GpioStatePayload extends MqttEnvelope {
  pin: number;
  level: GpioLevel | null;
  known: boolean;
}

export interface GpioResultLine {
  pin: number;
  requested: GpioLevel;
  readback: GpioLevel | null;
  ok: boolean;
  error?: string;
}

export interface GpioResultPayload extends MqttEnvelope {
  id: string;
  ok: boolean;
  lines: GpioResultLine[];
}

/** The programs a node can run; an update names its target with one. */
export enum AgentApp {
  Linux = 'agent-linux',
  MicroPython = 'agent-micropython',
}

const AGENT_APPS = new Set<unknown>(Object.values(AgentApp));

export function isAgentApp(value: unknown): value is AgentApp {
  return AGENT_APPS.has(value);
}

/** Added in contract 1.1. Owned, expiring and never retained, exactly like `gpio/set`. */
interface UpdateCommandFields extends MqttEnvelope {
  id: string;
  issuedBy: string;
  /** Rejected as COMMAND_EXPIRED after this instant. */
  expiresAt: string;
  app: AgentApp;
  /** `<contract major>.<contract minor>.<patch>`, with `-dev+<commit>` for a bench build; a node refuses one for another major. */
  version: string;
}

export interface BundleUpdateCommandPayload extends UpdateCommandFields {
  /** Absent before 1.6, so a bundle is what an order without it means. */
  through?: UpdatesThrough.Bundle;
  manifestUrl: string;
  /** Lowercase hex of the manifest's bytes; the manifest carries each file's own sha256. */
  manifestSha256: string;
}

/** Added in 1.6: apt checks the signed index and each package's hash, so the order names only the version. */
export interface AptUpdateCommandPayload extends UpdateCommandFields {
  through: UpdatesThrough.Apt;
}

export type UpdateCommandPayload =
  BundleUpdateCommandPayload | AptUpdateCommandPayload;

export enum UpdateState {
  Downloading = 'downloading',
  Verifying = 'verifying',
  Installing = 'installing',
  Restarting = 'restarting',
  Healthy = 'healthy',
  RolledBack = 'rolled-back',
  Failed = 'failed',
}

/** Added in contract 1.1: how one update command is going, keyed by the command's `id`. */
export interface UpdateStatusPayload extends MqttEnvelope {
  id: string;
  state: UpdateState;
  /** Why it failed or rolled back; optional on the states that are going well. */
  reason?: string;
}

/** Added in contract 1.5. One line the node claims, and the level it holds whenever nobody drives it. */
export interface NodeConfigLine {
  pin: number;
  failsafe: GpioLevel;
}

export interface NodeConfigProbe {
  rom: string;
  sensorId: string;
}

/** What the node reads. Omitted fields keep the agent's defaults. */
export interface NodeConfigSensor {
  kind: 'none' | 'scd4x' | 'ds18b20' | 'simulated';
  sensorId?: string;
  sampleIntervalS?: number;
  temperatureOffsetC?: number;
  altitudeM?: number;
  probes?: NodeConfigProbe[];
}

/** Added in contract 1.5: the node's whole configuration, replacing the last. Owned, expiring and never retained. */
export interface NodeConfigPayload extends MqttEnvelope {
  id: string;
  issuedBy: string;
  /** Rejected as COMMAND_EXPIRED after this instant. */
  expiresAt: string;
  /** The leader's count, which the node reports back in its hello; the node never orders by it. */
  revision: number;
  sensor: NodeConfigSensor;
  lines: NodeConfigLine[];
  /** Added in 1.7, in whole seconds; absent means the agent's default. */
  deadManS?: number;
  /** Added in 1.8: absent leaves the node's boot file alone. */
  boardSettings?: BoardSettings;
}

/** Added in contract 1.8: restart the whole board, once. Owned, expiring and never retained; the hello answers it. */
export interface RebootCommandPayload extends MqttEnvelope {
  id: string;
  issuedBy: string;
  /** Rejected as COMMAND_EXPIRED after this instant. */
  expiresAt: string;
}

export interface RefusedPin {
  pin: number;
  reason: string;
}

/** Added in contract 1.5: the node's answer to one `config`, keyed by the command's `id`. */
export interface NodeConfigResultPayload extends MqttEnvelope {
  id: string;
  revision: number;
  accepted: boolean;
  /** Why it was refused, when it was. */
  reason?: string;
  refusedPins?: RefusedPin[];
}

export enum AlarmCode {
  ReadbackMismatch = 'READBACK_MISMATCH',
  GpioChipLost = 'GPIO_CHIP_LOST',
  GpioLineBusy = 'GPIO_LINE_BUSY',
  SensorTimeout = 'SENSOR_TIMEOUT',
  SensorSelftestFail = 'SENSOR_SELFTEST_FAIL',
  I2cNack = 'I2C_NACK',
  DeadmanTripped = 'DEADMAN_TRIPPED',
  DeadmanCleared = 'DEADMAN_CLEARED',
  CommandExpired = 'COMMAND_EXPIRED',
  RetainedCommandDropped = 'RETAINED_COMMAND_DROPPED',
  ControllerConflict = 'CONTROLLER_CONFLICT',
  NoProgress = 'NO_PROGRESS',
  MinDwellClamped = 'MIN_DWELL_CLAMPED',
  SafeStateEntered = 'SAFE_STATE_ENTERED',
  /** Added in 1.5: the leader's saved settings could not all be applied at start, so it runs without them. */
  SettingsNotApplied = 'SETTINGS_NOT_APPLIED',
}

export interface AlarmPayload extends MqttEnvelope {
  code: AlarmCode;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  details?: Record<string, unknown>;
}

// Commands are never retained: read docs/Safety.md before changing any flag here.
export const mqttQos = {
  hello: { qos: 1, retain: false },
  status: { qos: 1, retain: true },
  sample: { qos: 0, retain: false },
  gpioSet: { qos: 1, retain: false },
  gpioState: { qos: 1, retain: true },
  gpioResult: { qos: 1, retain: false },
  /** QoS 0: a missed heartbeat must LOOK missed, not be redelivered late. */
  heartbeat: { qos: 0, retain: false },
  /** Never retained: a retained alarm resurrects a cleared fault. */
  alarm: { qos: 1, retain: false },
  update: { qos: 1, retain: false },
  updateStatus: { qos: 1, retain: false },
  nodeConfig: { qos: 1, retain: false },
  nodeConfigResult: { qos: 1, retain: false },
  reboot: { qos: 1, retain: false },
  serverStatus: { qos: 1, retain: true },
  /** Never retained: a replayed request would only repeat the hello every connect already sends. */
  helloRequest: { qos: 1, retain: false },
} as const;
