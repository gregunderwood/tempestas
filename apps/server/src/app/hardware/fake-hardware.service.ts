import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { NEVER, Subject, type Observable } from 'rxjs';
import {
  AgentApp,
  ApiErrorCode,
  DEFAULT_DEAD_MAN_S,
  MQTT_CONTRACT_MINOR,
  NodeKind,
  UpdateState,
  type FoundProbe,
  type MetricKey,
  type NodeCapabilities,
  type NodeId,
  type SensorCapability,
  type UpdatesThrough,
} from '@tempestas/domain';
import {
  HardwareError,
  HardwareService,
  type NodeAvailability,
  type NodeHello,
  type PinCommand,
  type PinStateReport,
  type SensorRefusal,
  type SensorSample,
  type NodeConfigOrder,
  type NodeConfigResultReport,
  type SettingsProblemReport,
  type UpdateOrder,
  type UpdateStatusReport,
} from './hardware.service';
import { Clock, SystemClock } from '../common/clock';
import type { ControllerRole } from '../common/controller-role';
import { MINUTES_PER_DAY } from '../common/time-units';
import { FakeBoard } from './fake-board';
import { toPinKey } from './pin-key';

const SIM_PI_NODE_ID = 'sim-pi';
const SIM_ESP32_NODE_ID = 'sim-esp32';

/** Pins as wired on elantris, so a device created in dev works in production. */
const BURNER_PIN = 5;
const FAN_PIN = 6;
const SPARE_RELAY_PIN = 4;
/** The relay board is active-LOW, so 0 means energised. */
const ON_LEVEL_ACTIVE_LOW = 0;

export const DEFAULT_TICK_MS = 10_000;
const SIM_CONTRACT_VERSION = 1;
const SIM_LINUX_AGENT_VERSION = '1.2.0';
// The MicroPython agent does not take `update` yet, so its stand-in must not either.
const SIM_MICROPYTHON_CONTRACT_MINOR = 0;
const SIM_MICROPYTHON_AGENT_VERSION = '1.0.8';
const UPDATE_STEP_MS = 1_500;
/** Long enough to see the node go offline and come back; a real Pi takes over a minute. */
const REBOOT_STEPS = 4;
const STATES_BEFORE_RESTART = [
  UpdateState.Downloading,
  UpdateState.Verifying,
  UpdateState.Installing,
  UpdateState.Restarting,
];

// Measured on the greenhouse on 2026-09-10: a shape model, not a fitted one.
const OUTDOOR_CO2_PPM = 420;
/** Leakage is a FRACTION of the gradient to outside air, never a flat rate. */
const LEAK_FRACTION_PER_MINUTE = 0.027;
/** Gross output once alight: ~88 ppm/min net at baseline, where leakage is small. */
const BURNER_CO2_PPM_PER_MINUTE = 91;
/** Output takes this long to show at the sensor - mixing plus warm-up. */
const BURNER_WARMUP_MINUTES = 2.5;
/** ~1 °C per 15 minutes of run time. */
const BURNER_DEG_C_PER_MINUTE = 0.067;
/** A fan clears a good share of the excess each minute. */
const FAN_CLEAR_FRACTION_PER_MINUTE = 0.25;
const FAN_COOLING_DEG_C_PER_MINUTE = 0.4;
const CO2_CEILING_PPM = 2500;
const CO2_NOISE_PPM = 4;
const PROBE_NOISE_DEG_C = 0.06;

const START_MINUTE_OF_DAY = 6 * 60;
const DIURNAL_MEAN_DEG_C = 18;
const DIURNAL_AMPLITUDE_DEG_C = 7;
/** The coldest point of the day, 05:00. */
const DIURNAL_COLDEST_MINUTE = 300;
const TEMPERATURE_RELAXATION_PER_MINUTE = 0.05;
/** Two sensors in one climate a few tenths apart, as patji's probes were in one glass of water. */
const SIM_PI_TEMPERATURE_BIAS_DEG_C = 0.35;
const SIM_ESP32_TEMPERATURE_BIAS_DEG_C = -0.25;

const START_TEMPERATURE_DEG_C = 18;
const START_CO2_PPM = 600;
const START_HUMIDITY_PCT = 55;
const START_VAPOUR_PRESSURE_HPA = 11.3;

const BURNER_VAPOUR_HPA_PER_MINUTE = 0.12;
const FAN_VAPOUR_HPA_PER_MINUTE = 0.5;
const MIN_VAPOUR_PRESSURE_HPA = 4;
const MAX_VAPOUR_PRESSURE_HPA = 28;
const MIN_HUMIDITY_PCT = 20;
const MAX_HUMIDITY_PCT = 99;

/** Magnus coefficients, the same form the docs use. */
const MAGNUS_BASE_HPA = 6.112;
const MAGNUS_SLOPE = 17.62;
const MAGNUS_OFFSET_DEG_C = 243.12;

export interface FakeNodeSpec {
  nodeId: NodeId;
  /** The lines it claims until the leader sends it others. */
  pins: number[];
  sensorId: string | null;
  /** A fixed error per metric, added to the true climate, for a calibration to correct. */
  sensorBias?: Partial<Record<MetricKey, number>>;
  /** Takes its settings from the leader, as a Linux agent with no agent.toml does. */
  takesConfig?: boolean;
  /** Has a boot file and a helper, as a packaged Linux agent on a Pi does. */
  hasBoard?: boolean;
  /** How it installs an update; absent says nothing, as an agent older than contract 1.6. */
  updatesThrough?: UpdatesThrough;
}

interface NamedProbe {
  sensorId: string;
  probe: FoundProbe | null;
}

export interface FakeStartingClimate {
  co2Ppm: number;
  /** Minutes the burner has already been alight, so a run can start past its warm-up. */
  burnerMinutes: number;
}

export const DEFAULT_STARTING_CLIMATE: FakeStartingClimate = {
  co2Ppm: START_CO2_PPM,
  burnerMinutes: 0,
};

export const DEFAULT_FAKE_NODES: FakeNodeSpec[] = [
  {
    nodeId: SIM_PI_NODE_ID,
    pins: [BURNER_PIN, FAN_PIN, SPARE_RELAY_PIN],
    sensorId: 'scd4x-0',
    sensorBias: { temperature: SIM_PI_TEMPERATURE_BIAS_DEG_C },
    takesConfig: true,
    hasBoard: true,
  },
  // Sensor-only, no GPIO: proves the multi-node path and the capability model.
  {
    nodeId: SIM_ESP32_NODE_ID,
    pins: [],
    sensorId: 'scd4x-1',
    sensorBias: { temperature: SIM_ESP32_TEMPERATURE_BIAS_DEG_C },
  },
];

// A closed loop, not a random number generator: see docs/Architecture.md.
@Injectable()
export class FakeHardwareService
  extends HardwareService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FakeHardwareService.name);
  private readonly samples = new Subject<SensorSample>();
  private readonly availability = new Subject<NodeAvailability>();
  private readonly hello = new Subject<NodeHello>();
  private readonly pinStates = new Subject<PinStateReport>();
  private readonly updateStatuses = new Subject<UpdateStatusReport>();
  private readonly nodeConfigResults = new Subject<NodeConfigResultReport>();
  private readonly settingsProblems = new Subject<SettingsProblemReport>();
  private readonly appliedConfigByNode = new Map<NodeId, NodeConfigOrder>();
  private readonly boardByNode: ReadonlyMap<NodeId, FakeBoard>;
  private readonly rebootingNodes = new Set<NodeId>();
  private readonly agentVersionByNode = new Map<NodeId, string>();
  private readonly scheduledTimers = new Set<NodeJS.Timeout>();
  private readonly levelByPin = new Map<string, number>();
  private readonly lastReports = new Map<string, PinStateReport>();
  private readonly sequenceByNode = new Map<NodeId, number>();
  private timer: NodeJS.Timeout | null = null;

  private temperature = START_TEMPERATURE_DEG_C;
  private co2: number;
  private humidity = START_HUMIDITY_PCT;
  /** Water in the air, hPa. Humidity is derived from this and temperature. */
  private vapourPressure = START_VAPOUR_PRESSURE_HPA;
  /** Consecutive minutes the burner has been alight, for the warm-up ramp. */
  private burnerMinutes: number;
  private minuteOfDay = START_MINUTE_OF_DAY;

  constructor(
    private readonly nodes: FakeNodeSpec[] = DEFAULT_FAKE_NODES,
    private readonly tickMs = DEFAULT_TICK_MS,
    startingClimate: FakeStartingClimate = DEFAULT_STARTING_CLIMATE,
    private readonly clock: Clock = new SystemClock(),
    private readonly role: ControllerRole = 'leader',
  ) {
    super();
    this.boardByNode = new Map(
      nodes
        .filter((node) => node.hasBoard)
        .map((node) => [node.nodeId, new FakeBoard()]),
    );
    this.co2 = startingClimate.co2Ppm;
    this.burnerMinutes = startingClimate.burnerMinutes;
  }

  get isLeader(): boolean {
    return this.role === 'leader';
  }

  readonly samples$: Observable<SensorSample> = this.samples.asObservable();
  // The fake's probes never fail; a refusal is tested through the codec and the ingest.
  readonly sensorRefusals$: Observable<SensorRefusal> = NEVER;
  readonly availability$: Observable<NodeAvailability> =
    this.availability.asObservable();
  readonly hello$: Observable<NodeHello> = this.hello.asObservable();
  readonly pinStates$: Observable<PinStateReport> =
    this.pinStates.asObservable();
  readonly updateStatuses$: Observable<UpdateStatusReport> =
    this.updateStatuses.asObservable();
  readonly nodeConfigResults$: Observable<NodeConfigResultReport> =
    this.nodeConfigResults.asObservable();
  readonly settingsProblems$: Observable<SettingsProblemReport> =
    this.settingsProblems.asObservable();

  // `hello` is not retained, so announcing before every onModuleInit has subscribed would be lost.
  onApplicationBootstrap(): void {
    this.start();
  }

  start(): void {
    if (this.timer) return;
    for (const node of this.nodes) {
      this.hello.next(this.helloFor(node));
      this.availability.next({
        nodeId: node.nodeId,
        online: true,
        at: this.clock.now(),
      });
    }
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.logger.log(
      `Fake hardware started with ${this.nodes.length} simulated nodes`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const scheduledTimer of this.scheduledTimers)
      clearTimeout(scheduledTimer);
    this.scheduledTimers.clear();
  }

  /** Lets tests drive an arbitrary node announcing itself, including unknown ones. */
  emitHello(hello: NodeHello): void {
    this.hello.next(hello);
  }

  emitAvailability(availability: NodeAvailability): void {
    this.availability.next(availability);
  }

  async setPin(nodeId: NodeId, command: PinCommand): Promise<void> {
    this.refuseIfFollower('set a pin');
    this.requireExposedPin(nodeId, command.pin);
    this.refuseWhileRebooting(nodeId);
    this.reportLevel(nodeId, command);
  }

  private refuseWhileRebooting(nodeId: NodeId): void {
    if (!this.rebootingNodes.has(nodeId)) return;
    throw new HardwareError(
      ApiErrorCode.NodeOffline,
      `Simulated agent ${nodeId} is rebooting`,
    );
  }

  private reportLevel(nodeId: NodeId, command: PinCommand): void {
    const pinKey = toPinKey(nodeId, command.pin);
    this.levelByPin.set(pinKey, command.level);
    const report: PinStateReport = {
      nodeId,
      pin: command.pin,
      level: command.level,
      known: true,
      observedAt: this.clock.now(),
      live: true,
    };
    this.lastReports.set(pinKey, report);
    this.pinStates.next(report);
  }

  lastPinReport(nodeId: NodeId, pin: number): PinStateReport | null {
    return this.lastReports.get(toPinKey(nodeId, pin)) ?? null;
  }

  async sendUpdate(nodeId: NodeId, order: UpdateOrder): Promise<void> {
    this.refuseIfFollower('update an agent');
    this.playUpdateThrough(this.requireNode(nodeId), order);
  }

  // Answered with the Linux agent's messages: accepted, then a hello with its revision. Its restart, dropping each line to failsafe, is not played.
  async sendNodeConfig(nodeId: NodeId, order: NodeConfigOrder): Promise<void> {
    this.refuseIfFollower('configure an agent');
    const node = this.requireNode(nodeId);
    this.scheduleAfterSteps(1, () => {
      this.nodeConfigResults.next({
        nodeId,
        id: order.id,
        revision: order.revision,
        accepted: node.takesConfig === true,
        reason: node.takesConfig
          ? null
          : 'this agent takes no settings from the leader',
        refusedPins: [],
      });
      if (!node.takesConfig) return;
      this.appliedConfigByNode.set(nodeId, order);
      this.boardByNode.get(nodeId)?.write(order);
      this.hello.next(this.helloFor(node));
    });
  }

  async sendReboot(nodeId: NodeId, orderId: string): Promise<void> {
    this.refuseIfFollower('reboot an agent');
    const node = this.requireNode(nodeId);
    const board = this.boardByNode.get(nodeId);
    if (!board) {
      throw new HardwareError(
        ApiErrorCode.NodeNotRebootable,
        `Simulated agent ${nodeId} has no board to reboot`,
      );
    }
    board.acceptReboot(orderId);
    this.scheduleAfterSteps(1, () => this.goOffline(nodeId));
    this.scheduleAfterSteps(1 + REBOOT_STEPS, () => this.comeBack(node, board));
  }

  private goOffline(nodeId: NodeId): void {
    this.rebootingNodes.add(nodeId);
    this.announceAvailability(nodeId, false);
  }

  private comeBack(node: FakeNodeSpec, board: FakeBoard): void {
    board.startUp();
    this.rebootingNodes.delete(node.nodeId);
    this.hello.next(this.helloFor(node));
    this.announceAvailability(node.nodeId, true);
    this.claimLinesAtFailsafe(node.nodeId);
  }

  private announceAvailability(nodeId: NodeId, online: boolean): void {
    this.availability.next({ nodeId, online, at: this.clock.now() });
  }

  private claimLinesAtFailsafe(nodeId: NodeId): void {
    const lines = this.appliedConfigByNode.get(nodeId)?.lines ?? [];
    for (const line of lines) {
      this.reportLevel(nodeId, { pin: line.pin, level: line.failsafe });
    }
  }

  // The simulated agents never wait on a heartbeat, so there is nothing to record.
  recordAcceptedHello(): void {
    return;
  }

  getPin(nodeId: NodeId, pin: number): number | undefined {
    return this.levelByPin.get(toPinKey(nodeId, pin));
  }

  // Leakage scales with the gradient to outside air; see docs/Rules and Climate.md.
  tick(): void {
    const isBurnerOn =
      this.getPin(SIM_PI_NODE_ID, BURNER_PIN) === ON_LEVEL_ACTIVE_LOW;
    const isFanOn =
      this.getPin(SIM_PI_NODE_ID, FAN_PIN) === ON_LEVEL_ACTIVE_LOW;

    this.burnerMinutes = isBurnerOn ? this.burnerMinutes + 1 : 0;
    const output = Math.min(1, this.burnerMinutes / BURNER_WARMUP_MINUTES);

    this.advanceTemperature(isBurnerOn, isFanOn, output);
    this.advanceCo2(isBurnerOn, isFanOn, output);
    this.advanceHumidity(isBurnerOn, isFanOn, output);
    this.emitSamples();
  }

  // Typed failures, so an ordinary condition in local dev is never an opaque 500.
  private requireExposedPin(nodeId: NodeId, pin: number): FakeNodeSpec {
    const node = this.requireNode(nodeId);
    if (!this.listExposedPins(node).includes(pin)) {
      throw new HardwareError(
        ApiErrorCode.PinNotAvailable,
        `Agent ${nodeId} does not expose pin ${pin}`,
      );
    }
    return node;
  }

  private requireNode(nodeId: NodeId): FakeNodeSpec {
    const node = this.nodes.find((candidate) => candidate.nodeId === nodeId);
    if (!node) {
      throw new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        `Unknown simulated agent ${nodeId}; the fake driver only knows ` +
          this.nodes.map((known) => known.nodeId).join(', '),
      );
    }
    return node;
  }

  private playUpdateThrough(node: FakeNodeSpec, order: UpdateOrder): void {
    STATES_BEFORE_RESTART.forEach((state, step) =>
      this.scheduleAfterSteps(step + 1, () =>
        this.reportUpdate(node.nodeId, order.id, state),
      ),
    );
    this.scheduleAfterSteps(STATES_BEFORE_RESTART.length + 1, () => {
      this.agentVersionByNode.set(node.nodeId, order.version);
      this.hello.next(this.helloFor(node));
      this.reportUpdate(node.nodeId, order.id, UpdateState.Healthy);
    });
  }

  private scheduleAfterSteps(steps: number, action: () => void): void {
    const scheduledTimer = setTimeout(() => {
      this.scheduledTimers.delete(scheduledTimer);
      action();
    }, steps * UPDATE_STEP_MS);
    this.scheduledTimers.add(scheduledTimer);
  }

  private reportUpdate(nodeId: NodeId, id: string, state: UpdateState): void {
    this.updateStatuses.next({ nodeId, id, state, reason: null });
  }

  private listExposedPins(spec: FakeNodeSpec): number[] {
    const appliedConfig = this.appliedConfigByNode.get(spec.nodeId);
    return appliedConfig
      ? appliedConfig.lines.map((line) => line.pin)
      : spec.pins;
  }

  // Only the Linux agent's stand-in reports one: the MicroPython agent is on an older contract.
  private findRunningDeadMan(spec: FakeNodeSpec): number | null {
    if (!spec.takesConfig) return null;
    return (
      this.appliedConfigByNode.get(spec.nodeId)?.deadManS ?? DEFAULT_DEAD_MAN_S
    );
  }

  private helloFor(spec: FakeNodeSpec): NodeHello {
    const isEsp32 = spec.nodeId === SIM_ESP32_NODE_ID;
    const capabilities: NodeCapabilities = {
      contractVersion: SIM_CONTRACT_VERSION,
      contractMinor: isEsp32
        ? SIM_MICROPYTHON_CONTRACT_MINOR
        : MQTT_CONTRACT_MINOR,
      ...(this.listExposedPins(spec).length
        ? { gpio: { pins: this.listExposedPins(spec), supportsReadback: true } }
        : {}),
      sensors: this.listSensors(spec),
      hasRtc: !isEsp32,
    };
    return {
      nodeId: spec.nodeId,
      kind: isEsp32 ? NodeKind.Esp32 : NodeKind.RaspberryPi,
      agentName: isEsp32 ? AgentApp.MicroPython : AgentApp.Linux,
      agentVersion:
        this.agentVersionByNode.get(spec.nodeId) ??
        (isEsp32 ? SIM_MICROPYTHON_AGENT_VERSION : SIM_LINUX_AGENT_VERSION),
      capabilities,
      bootId: `sim-${Date.now()}`,
      configRevision:
        this.appliedConfigByNode.get(spec.nodeId)?.revision ?? null,
      configId: this.appliedConfigByNode.get(spec.nodeId)?.id ?? null,
      takesConfig: spec.takesConfig === true,
      updatesThrough: spec.updatesThrough ?? null,
      deadManS: this.findRunningDeadMan(spec),
      board: this.boardByNode.get(spec.nodeId)?.describe() ?? null,
      receivedAt: this.clock.now(),
    };
  }

  private listSensors(spec: FakeNodeSpec): SensorCapability[] {
    const namedProbes = this.listNamedProbes(spec.nodeId);
    if (namedProbes.length > 0) {
      return namedProbes.map(({ sensorId }) => ({
        sensorId,
        kind: 'ds18b20',
        metrics: ['temperature'],
        sampleIntervalMs: this.tickMs,
      }));
    }
    if (!spec.sensorId) return [];
    return [
      {
        sensorId: spec.sensorId,
        kind: 'scd4x',
        metrics: ['temperature', 'humidity', 'co2'],
        sampleIntervalMs: this.tickMs,
      },
    ];
  }

  /** The probes the leader named, whether or not each is on the bus. */
  private listNamedProbes(nodeId: NodeId): NamedProbe[] {
    const sensor = this.appliedConfigByNode.get(nodeId)?.sensor;
    if (sensor?.kind !== 'ds18b20') return [];
    const found = this.boardByNode.get(nodeId)?.findProbes() ?? [];
    return (sensor.probes ?? []).map(({ rom, sensorId }) => ({
      sensorId,
      probe: found.find((candidate) => candidate.rom === rom) ?? null,
    }));
  }

  private advanceTemperature(
    isBurnerOn: boolean,
    isFanOn: boolean,
    output: number,
  ): void {
    this.minuteOfDay = (this.minuteOfDay + 1) % MINUTES_PER_DAY;
    let delta =
      (this.diurnalBaseline() - this.temperature) *
      TEMPERATURE_RELAXATION_PER_MINUTE;
    if (isBurnerOn) delta += BURNER_DEG_C_PER_MINUTE * output;
    if (isFanOn) delta -= FAN_COOLING_DEG_C_PER_MINUTE;
    this.temperature = Math.round((this.temperature + delta) * 100) / 100;
  }

  private diurnalBaseline(): number {
    const phase = (this.minuteOfDay - DIURNAL_COLDEST_MINUTE) / MINUTES_PER_DAY;
    return (
      DIURNAL_MEAN_DEG_C +
      DIURNAL_AMPLITUDE_DEG_C * Math.sin(phase * 2 * Math.PI)
    );
  }

  private advanceCo2(
    isBurnerOn: boolean,
    isFanOn: boolean,
    output: number,
  ): void {
    const excess = this.co2 - OUTDOOR_CO2_PPM;
    let co2Delta = -excess * LEAK_FRACTION_PER_MINUTE;
    if (isBurnerOn) co2Delta += BURNER_CO2_PPM_PER_MINUTE * output;
    if (isFanOn) co2Delta -= excess * FAN_CLEAR_FRACTION_PER_MINUTE;
    this.co2 = clamp(
      Math.round(this.co2 + co2Delta + jitter(CO2_NOISE_PPM)),
      OUTDOOR_CO2_PPM,
      CO2_CEILING_PPM,
    );
  }

  // Derived from the water in the air, so RH falls as the burner warms it, as on the real sensor.
  private advanceHumidity(
    isBurnerOn: boolean,
    isFanOn: boolean,
    output: number,
  ): void {
    if (isBurnerOn)
      this.vapourPressure += BURNER_VAPOUR_HPA_PER_MINUTE * output;
    if (isFanOn) this.vapourPressure -= FAN_VAPOUR_HPA_PER_MINUTE;
    this.vapourPressure = clamp(
      this.vapourPressure,
      MIN_VAPOUR_PRESSURE_HPA,
      MAX_VAPOUR_PRESSURE_HPA,
    );
    this.humidity = clamp(
      (100 * this.vapourPressure) / saturationPressure(this.temperature),
      MIN_HUMIDITY_PCT,
      MAX_HUMIDITY_PCT,
    );
  }

  private emitSamples(): void {
    for (const node of this.nodes) {
      if (this.rebootingNodes.has(node.nodeId)) continue;
      const namedProbes = this.listNamedProbes(node.nodeId);
      if (namedProbes.length > 0) {
        this.emitProbeSamples(node.nodeId, namedProbes);
        continue;
      }
      if (!node.sensorId) continue;
      const nodeSeq = (this.sequenceByNode.get(node.nodeId) ?? 0) + 1;
      this.sequenceByNode.set(node.nodeId, nodeSeq);
      this.samples.next({
        nodeId: node.nodeId,
        sensorId: node.sensorId,
        receivedAt: this.clock.now(),
        temperature: addBias(this.temperature, node.sensorBias?.temperature),
        humidity: addBias(
          Math.round(this.humidity * 10) / 10,
          node.sensorBias?.humidity,
        ),
        co2: addBias(this.co2, node.sensorBias?.co2),
        nodeSeq,
      });
    }
  }

  private emitProbeSamples(nodeId: NodeId, namedProbes: NamedProbe[]): void {
    for (const { sensorId, probe } of namedProbes) {
      if (probe?.temperatureC == null) continue;
      const nodeSeq = (this.sequenceByNode.get(nodeId) ?? 0) + 1;
      this.sequenceByNode.set(nodeId, nodeSeq);
      this.samples.next({
        nodeId,
        sensorId,
        receivedAt: this.clock.now(),
        temperature: addBias(probe.temperatureC, jitter(PROBE_NOISE_DEG_C)),
        humidity: null,
        co2: null,
        nodeSeq,
      });
    }
  }
}

/** Saturation vapour pressure, hPa. */
function saturationPressure(temperatureDegC: number): number {
  return (
    MAGNUS_BASE_HPA *
    Math.exp(
      (MAGNUS_SLOPE * temperatureDegC) /
        (MAGNUS_OFFSET_DEG_C + temperatureDegC),
    )
  );
}

function addBias(trueValue: number, bias: number | undefined): number {
  if (bias === undefined) return trueValue;
  return Math.round((trueValue + bias) * 100) / 100;
}

/** Small measurement noise, so a gauge moves the way a real one does. */
function jitter(amplitude: number): number {
  return (Math.random() - 0.5) * 2 * amplitude;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
