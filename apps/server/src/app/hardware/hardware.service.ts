import type { Observable } from 'rxjs';
import {
  ApiErrorCode,
  type AgentApp,
  type BoardReport,
  type BoardSettings,
  type GpioLevel,
  type NodeCapabilities,
  type NodeConfigLine,
  type NodeConfigSensor,
  type NodeId,
  type NodeKind,
  type RefusedPin,
  type UpdatesThrough,
  type UpdateState,
} from '@tempestas/domain';

// Keeps drivers free of HTTP; `translateHardwareError` maps the code to a status, never a bare 500.
export class HardwareError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HardwareError';
  }
}

/** The command was published but not confirmed, so the node may still act on it. */
export class UnconfirmedCommandError extends HardwareError {}

export interface SensorSample {
  nodeId: NodeId;
  sensorId: string;
  /** Server-stamped on receipt; a node's own clock is diagnostic only. */
  receivedAt: Date;
  temperature: number;
  /** Null when the sensor has none: a DS18B20 measures temperature only. */
  humidity: number | null;
  /** Null means unknown, never zero: a node never substitutes a last-known-good value. */
  co2: number | null;
  nodeSeq: number | null;
}

/** A sample a node refused to give a temperature for, and why. Never a reading. */
export interface SensorRefusal {
  nodeId: NodeId;
  sensorId: string;
  receivedAt: Date;
  /** The node's own words, such as `PROBE_MISSING` or `RATE_IMPLAUSIBLE (40 C/min > 10)`. */
  reason: string;
}

/** A node announcing itself. Unknown slugs land in the registry as `pending`. */
export interface NodeHello {
  nodeId: NodeId;
  kind: NodeKind;
  /** Null from agents that predate contract 1.0's agent name. */
  agentName: string | null;
  agentVersion: string;
  capabilities: NodeCapabilities;
  /** Changes on every node restart, so a bounce is detectable. */
  bootId: string;
  /** The revision of the leader's configuration it runs; null for none. */
  configRevision: number | null;
  /** The id of the config command that revision came in; null for none. */
  configId: string | null;
  /** False for a node configured on the node itself, or whose agent cannot take settings. */
  takesConfig: boolean;
  /** How the agent installs an update; null for one older than contract 1.6, which takes bundles. */
  updatesThrough: UpdatesThrough | null;
  /** The dead-man the node runs, in seconds; null for an agent older than contract 1.7. */
  deadManS: number | null;
  /** The board's own report; null for an agent older than contract 1.8, or with no real board. */
  board: BoardReport | null;
  receivedAt: Date;
}

export interface NodeAvailability {
  nodeId: NodeId;
  online: boolean;
  at: Date;
}

export interface PinStateReport {
  nodeId: NodeId;
  pin: number;
  /** `null` with `known: false` means unknown. Unknown is NOT off. */
  level: GpioLevel | null;
  known: boolean;
  /** The node's own timestamp: it becomes `offAt`, so it decides when the cooldown started. */
  observedAt: Date;
  /** Published while we were subscribed, not a retained replay. */
  live: boolean;
}

export interface PinCommand {
  pin: number;
  level: GpioLevel;
  label?: string;
}

interface UpdateOrderFields {
  id: string;
  app: AgentApp;
  version: string;
}

export interface BundleUpdateOrder extends UpdateOrderFields {
  manifestUrl: string;
  manifestSha256: string;
}

/** apt checks the signed index and each package's hash, so it carries only the version. */
export interface AptUpdateOrder extends UpdateOrderFields {
  through: UpdatesThrough.Apt;
}

export type UpdateOrder = BundleUpdateOrder | AptUpdateOrder;

export interface NodeConfigOrder {
  id: string;
  revision: number;
  sensor: NodeConfigSensor;
  lines: NodeConfigLine[];
  /** Null sends none. The caller leaves it out for a node older than contract 1.7. */
  deadManS: number | null;
  /** Null sends none, and the node's boot file is then left alone. The caller leaves it out for a node that takes none. */
  boardSettings: BoardSettings | null;
}

export interface NodeConfigResultReport {
  nodeId: NodeId;
  id: string;
  revision: number;
  accepted: boolean;
  reason: string | null;
  refusedPins: RefusedPin[];
}

/** A node's SETTINGS_NOT_APPLIED: its saved settings could not all run at start. */
export interface SettingsProblemReport {
  nodeId: NodeId;
  message: string;
}

export interface UpdateStatusReport {
  nodeId: NodeId;
  id: string;
  state: UpdateState;
  reason: string | null;
}

// The single seam to physical hardware; see docs/Architecture.md, "The hardware seam".
export abstract class HardwareService {
  /** Whether this server is the one allowed to command. */
  abstract readonly isLeader: boolean;

  /** Resolves only on a matching readback. Callers must not persist a change when it rejects. */
  abstract setPin(nodeId: NodeId, command: PinCommand): Promise<void>;

  /** Resolves once the broker has the command. Progress arrives on `updateStatuses$`. */
  abstract sendUpdate(nodeId: NodeId, order: UpdateOrder): Promise<void>;

  /** Resolves once the broker has the command. The node's answer arrives on `nodeConfigResults$`. */
  abstract sendNodeConfig(
    nodeId: NodeId,
    order: NodeConfigOrder,
  ): Promise<void>;

  /** Resolves once the broker has the command, and rejects with `UnconfirmedCommandError` when it may have it. The node answers in its next hellos. */
  abstract sendReboot(nodeId: NodeId, orderId: string): Promise<void>;

  /** Called once the hello is stored, so heartbeats name a version only the registry has taken. */
  abstract recordAcceptedHello(hello: NodeHello): void;

  abstract readonly samples$: Observable<SensorSample>;
  abstract readonly sensorRefusals$: Observable<SensorRefusal>;
  abstract readonly availability$: Observable<NodeAvailability>;
  abstract readonly hello$: Observable<NodeHello>;
  abstract readonly updateStatuses$: Observable<UpdateStatusReport>;
  abstract readonly nodeConfigResults$: Observable<NodeConfigResultReport>;
  abstract readonly settingsProblems$: Observable<SettingsProblemReport>;

  /** Every line-state report, including the dead-man and failsafe changes nobody asked for. */
  abstract readonly pinStates$: Observable<PinStateReport>;

  /** The last report for one pin since the node came online, so a new device starts from it. */
  abstract lastPinReport(nodeId: NodeId, pin: number): PinStateReport | null;

  // Refused locally, so a click on a follower's UI cannot manufacture a CONTROLLER_CONFLICT alarm.
  protected refuseIfFollower(action: string): void {
    if (this.isLeader) return;
    throw new HardwareError(
      ApiErrorCode.ControllerIsFollower,
      `This server is a follower and cannot ${action}. Promote it first.`,
    );
  }
}
