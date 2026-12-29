import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import { Subject, type Observable } from 'rxjs';
import {
  AlarmCode,
  ApiErrorCode,
  MQTT_ROOT,
  MQTT_SCHEMAS,
  mqttQos,
  mqttTopics,
  type GpioResultPayload,
  type HeartbeatPayload,
  type NodeId,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import {
  type ControllerRole,
  resolveControllerRole,
} from '../common/controller-role';
import { EnvironmentSetting } from '../common/environment-setting';
import {
  HardwareError,
  HardwareService,
  UnconfirmedCommandError,
  type NodeAvailability,
  type NodeHello,
  type PinStateReport,
  type PinCommand,
  type SensorRefusal,
  type SensorSample,
  type NodeConfigOrder,
  type NodeConfigResultReport,
  type SettingsProblemReport,
  type UpdateOrder,
  type UpdateStatusReport,
} from './hardware.service';
import {
  EMPTY_PAYLOAD_REASON,
  buildGpioSet,
  buildHelloRequest,
  buildStatus,
  buildNodeConfig,
  buildReboot,
  buildUpdate,
  decodeAlarm,
  decodeGpioState,
  decodeHello,
  decodeResult,
  decodeSample,
  decodeSensorRefusal,
  decodeStatus,
  decodeNodeConfigResult,
  decodeUpdateStatus,
  isCommandTopicKind,
  isEmptyPayload,
  parseJson,
  parseNodeTopic,
  readCommandIssuer,
  readHelloEnvironment,
  toGpioLines,
  verifyResult,
  type CommandTopicKind,
  type Decoded,
  type ParsedTopic,
} from './mqtt-codec';
import { isPinKeyOfNode, toPinKey } from './pin-key';
import { rejectAfter } from './reject-after';
import {
  confirmBrokerEnvironment,
  BrokerEnvironmentRefusedError,
  type BrokerEnvironmentCheck,
  type BrokerCredentials,
} from './broker-environment-check';

const COMMAND_TIMEOUT_MS = 5_000;
// Outlives the ack timeout, yet short enough that a queued or replayed command is refused.
const COMMAND_TTL_MS = 15_000;
const UPDATE_COMMAND_TTL_MS = 30_000;
const NODE_CONFIG_COMMAND_TTL_MS = 30_000;
const REBOOT_COMMAND_TTL_MS = 30_000;
const COMMAND_PUBLISH_TIMEOUT_MS = 5_000;
/** The node's dead-man counts these. Missing them is what makes it fail safe. */
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HELLO_WAIT_BEFORE_ASKING_AGAIN_MS = 60_000;
const HEARTBEATS_BEFORE_ASKING_AGAIN_FOR_HELLO =
  HELLO_WAIT_BEFORE_ASKING_AGAIN_MS / HEARTBEAT_INTERVAL_MS;
const WARN_THROTTLE_MS = 5 * 60 * 1000;
const CONFLICT_ALARM_WINDOW_MS = 10_000;
const RECONNECT_PERIOD_MS = 2_000;
const CONNECT_TIMEOUT_MS = 10_000;
// Outlasts one reconnect, so a broker that is only restarting still hears the server go.
export const GOODBYE_DEADLINE_MS = RECONNECT_PERIOD_MS + 1_000;
export const DEFAULT_MQTT_URL = 'mqtt://127.0.0.1:1883';
const SUBSCRIBE_OPTIONS = { qos: 1 } as const;
const CLEAR_RETAINED_OPTIONS = { qos: 1, retain: true } as const;
const UNKNOWN_SENSOR_ID = 'unknown';
const UNPARSED_PIN = -1;

interface OwnedCommand {
  topic: string;
  payload: object;
  qos: (typeof mqttQos)[keyof typeof mqttQos];
}

interface PendingCommand {
  nodeId: NodeId;
  commands: readonly PinCommand[];
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

// The only importer of `mqtt`. Its safety properties are in docs/Infrastructure/MQTT Contract.md.
@Injectable()
export class MqttHardwareService
  extends HardwareService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MqttHardwareService.name);
  private readonly samples = new Subject<SensorSample>();
  private readonly sensorRefusals = new Subject<SensorRefusal>();
  private readonly availability = new Subject<NodeAvailability>();
  private readonly hello = new Subject<NodeHello>();
  private readonly pinStates = new Subject<PinStateReport>();
  private readonly updateStatuses = new Subject<UpdateStatusReport>();
  private readonly nodeConfigResults = new Subject<NodeConfigResultReport>();
  private readonly settingsProblems = new Subject<SettingsProblemReport>();

  readonly samples$: Observable<SensorSample> = this.samples.asObservable();
  readonly sensorRefusals$: Observable<SensorRefusal> =
    this.sensorRefusals.asObservable();
  readonly pinStates$: Observable<PinStateReport> =
    this.pinStates.asObservable();
  readonly availability$: Observable<NodeAvailability> =
    this.availability.asObservable();
  readonly hello$: Observable<NodeHello> = this.hello.asObservable();
  readonly updateStatuses$: Observable<UpdateStatusReport> =
    this.updateStatuses.asObservable();
  readonly nodeConfigResults$: Observable<NodeConfigResultReport> =
    this.nodeConfigResults.asObservable();
  readonly settingsProblems$: Observable<SettingsProblemReport> =
    this.settingsProblems.asObservable();

  private client: MqttClient | null = null;
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly lastReports = new Map<string, PinStateReport>();
  private readonly isOnlineByNode = new Map<NodeId, boolean>();
  private readonly knownNodes = new Set<NodeId>();
  private readonly acceptedAgentVersionByNode = new Map<NodeId, string>();
  private readonly nodesFromAnotherEnvironment = new Set<NodeId>();
  private readonly nodesHelloedFromThisEnvironment = new Set<NodeId>();
  private readonly heartbeatsAwaitingHelloByNode = new Map<NodeId, number>();
  private readonly nodesAskedAgainForHello = new Set<NodeId>();
  private readonly lastActedAt = new Map<string, number>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private commandCount = 0;
  private connectCount = 0;

  private readonly controllerId = `nestjs-${process.pid}`;
  private readonly epoch: number;
  // A follower ingests everything, commands nothing, and neither heartbeats nor publishes the server status.
  private readonly role: ControllerRole;

  constructor(
    private readonly config: ConfigService,
    private readonly clock: Clock,
    private readonly environment: EnvironmentSetting = new EnvironmentSetting(
      config,
    ),
    private readonly checkBrokerEnvironment: BrokerEnvironmentCheck = confirmBrokerEnvironment,
  ) {
    super();
    this.epoch = this.clock.now().getTime();
    this.role = resolveControllerRole(
      this.config.get<string>('CONTROLLER_ROLE'),
      true,
    );
  }

  get isLeader(): boolean {
    return this.role === 'leader';
  }

  // Not in the constructor: every onModuleInit, the registry's included, must subscribe first.
  async onApplicationBootstrap(): Promise<void> {
    const url = this.config.get<string>('MQTT_URL', DEFAULT_MQTT_URL);
    if (this.environment.isVirtual) await this.refuseUnlessOwnBroker(url);
    const options = this.buildClientOptions();
    const client = connect(url, options);
    this.client = client;
    this.attachClientHandlers(client, url, options.clientId);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopHeartbeat();
    this.rejectPendingCommands();

    const client = this.client;
    this.client = null;
    if (!client) return;

    await this.sayGoodbye(client);
  }

  async setPin(nodeId: NodeId, command: PinCommand): Promise<void> {
    this.refuseIfFollower('set a pin');
    this.refuseUnlessHelloedFromThisEnvironment(nodeId);
    return this.dispatch(nodeId, [command]);
  }

  async sendUpdate(nodeId: NodeId, order: UpdateOrder): Promise<void> {
    this.refuseIfFollower('update a node');
    const payload = buildUpdate(
      { nodeId, now: this.clock.now() },
      this.controllerId,
      order,
      UPDATE_COMMAND_TTL_MS,
    );
    await this.publishOwnedCommand(nodeId, 'the update', {
      topic: mqttTopics.update(nodeId),
      payload,
      qos: mqttQos.update,
    });
  }

  async sendNodeConfig(nodeId: NodeId, order: NodeConfigOrder): Promise<void> {
    this.refuseIfFollower('configure a node');
    const payload = buildNodeConfig(
      { nodeId, now: this.clock.now() },
      this.controllerId,
      order,
      NODE_CONFIG_COMMAND_TTL_MS,
    );
    await this.publishOwnedCommand(nodeId, 'the configuration', {
      topic: mqttTopics.nodeConfig(nodeId),
      payload,
      qos: mqttQos.nodeConfig,
    });
  }

  async sendReboot(nodeId: NodeId, orderId: string): Promise<void> {
    this.refuseIfFollower('reboot a node');
    const payload = buildReboot(
      { nodeId, now: this.clock.now() },
      this.controllerId,
      orderId,
      REBOOT_COMMAND_TTL_MS,
    );
    await this.publishOwnedCommand(nodeId, 'the reboot', {
      topic: mqttTopics.reboot(nodeId),
      payload,
      qos: mqttQos.reboot,
    });
  }

  lastPinReport(nodeId: NodeId, pin: number): PinStateReport | null {
    return this.lastReports.get(toPinKey(nodeId, pin)) ?? null;
  }

  recordAcceptedHello(hello: NodeHello): void {
    this.acceptedAgentVersionByNode.set(hello.nodeId, hello.agentVersion);
  }

  // Before the real connection, which carries the will: refused here, the server has said nothing to the broker.
  private async refuseUnlessOwnBroker(url: string): Promise<void> {
    const name = this.environment.name;
    try {
      await this.checkBrokerEnvironment(url, this.readClientIdentity(), name);
    } catch (error: unknown) {
      const refusal =
        `Refusing to start: this server is the virtual environment "${name}", and ${url} is not its broker ` +
        `(${describeError(error)}). A virtual environment must never reach real equipment; see docs/Safety.md.`;
      this.logger.error(refusal);
      throw new BrokerEnvironmentRefusedError(refusal);
    }
    this.logger.log(
      `Virtual environment "${name}": ${url} carries its marker, so it is this environment's broker`,
    );
  }

  private readClientIdentity(): BrokerCredentials {
    const username = this.config.get<string>('MQTT_USERNAME', '');
    const password = this.config.get<string>('MQTT_PASSWORD', '');
    return {
      clientId: `tempestas-server-${process.pid}`,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    };
  }

  private buildClientOptions(): IClientOptions & { clientId: string } {
    return {
      ...this.readClientIdentity(),
      // A persistent session is a queue of commands waiting to replay on reconnect.
      clean: true,
      // Ours is the only subscribe, so its acknowledgement is a real SUBACK, not a library shortcut.
      resubscribe: false,
      reconnectPeriod: RECONNECT_PERIOD_MS,
      connectTimeout: CONNECT_TIMEOUT_MS,
      // Leader only: a follower crashing must not tell every node to fail safe.
      ...(this.isLeader ? { will: this.buildServerWill() } : {}),
    };
  }

  private buildServerWill(): IClientOptions['will'] {
    return {
      topic: mqttTopics.serverStatus,
      payload: Buffer.from(
        JSON.stringify(buildStatus('server', 'offline', this.clock.now())),
      ),
      qos: mqttQos.serverStatus.qos,
      retain: mqttQos.serverStatus.retain,
    };
  }

  private attachClientHandlers(
    client: MqttClient,
    url: string,
    clientId: string,
  ): void {
    client.on('connect', () => {
      this.logger.log(`Connected to ${url} as ${clientId}`);
      if (this.isStopping(client)) return;
      this.restartHelloWaits();
      void this.subscribeThenAskForHellos(client);
      this.startHeartbeat();
    });
    client.on('message', (topic, payload, packet) => {
      this.route(topic, payload, packet.retain === true);
    });
    client.on('error', (error) =>
      this.logger.error(`MQTT error: ${error.message}`),
    );
    client.on('reconnect', () =>
      this.logger.warn('Reconnecting to the broker'),
    );
    client.on('close', () => this.logger.warn('Broker connection closed'));
  }

  // Hellos are not retained, so the answers to an ask sent before the SUBACK are lost.
  private async subscribeThenAskForHellos(client: MqttClient): Promise<void> {
    const connectNumber = ++this.connectCount;
    await this.subscribeToAllNodes(client);
    // Queued while disconnected, it would replay ahead of the next connect's subscribe.
    if (!this.isStillConnectedAs(client, connectNumber)) return;
    if (this.isStopping(client)) return;
    await this.askEveryNodeForHello(client);
  }

  // A leader's `online` draws a hello; `server/status` is the leader's alone, so a follower asks on its own topic.
  private async askEveryNodeForHello(client: MqttClient): Promise<void> {
    if (this.isLeader) {
      // Even after a refused subscribe: the server is connected and heartbeating, and a retained `offline` says not.
      await this.announceOnline(client);
      return;
    }
    await this.requestHellos(client);
  }

  private async requestHellos(client: MqttClient): Promise<void> {
    try {
      await client.publishAsync(
        mqttTopics.helloRequest,
        JSON.stringify(buildHelloRequest(this.controllerId, this.clock.now())),
        mqttQos.helloRequest,
      );
      this.logger.log('Follower: asked every node for a hello');
    } catch (error: unknown) {
      this.logger.warn(
        `Could not ask the nodes for a hello, so each is learned only when it next says one: ${describeError(error)}`,
      );
    }
  }

  private isStillConnectedAs(
    client: MqttClient,
    connectNumber: number,
  ): boolean {
    return client.connected && connectNumber === this.connectCount;
  }

  // A broker that comes back during the goodbye must not hear `online` after `offline`.
  private isStopping(client: MqttClient): boolean {
    return client !== this.client;
  }

  private async subscribeToAllNodes(client: MqttClient): Promise<void> {
    try {
      await client.subscribeAsync(mqttTopics.allNodes, SUBSCRIBE_OPTIONS);
      this.logger.log(`Subscribed to ${mqttTopics.allNodes}`);
    } catch (error: unknown) {
      this.logger.error(
        `Failed to subscribe to ${mqttTopics.allNodes}, so no hello or reading will arrive: ${describeError(error)}`,
      );
    }
  }

  private async sayGoodbye(client: MqttClient): Promise<void> {
    try {
      await rejectAfter(
        this.goOfflineThenDisconnect(client),
        GOODBYE_DEADLINE_MS,
        `the broker did not answer within ${GOODBYE_DEADLINE_MS}ms`,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `Could not say goodbye to the broker, so it is left to publish the will: ${describeError(error)}`,
      );
      // Forced, because a graceful disconnect fires no will.
      client.end(true);
    }
  }

  // Explicit, because a graceful disconnect fires no will.
  private async goOfflineThenDisconnect(client: MqttClient): Promise<void> {
    if (this.isLeader) await this.publishServerStatus(client, 'offline');
    await client.endAsync();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private rejectPendingCommands(): void {
    for (const [id, command] of this.pendingCommands) {
      clearTimeout(command.timer);
      command.reject(new Error('Server is shutting down'));
      this.pendingCommands.delete(id);
    }
  }

  // Resolves on the broker's acknowledgement; what the node makes of it arrives on its own topic.
  private async publishOwnedCommand(
    nodeId: NodeId,
    description: string,
    command: OwnedCommand,
  ): Promise<void> {
    this.refuseUnlessHelloedFromThisEnvironment(nodeId);
    const client = this.requireConnectedClient();
    this.refuseIfKnownOffline(nodeId);
    try {
      await rejectAfter(
        client.publishAsync(
          command.topic,
          JSON.stringify(command.payload),
          command.qos,
        ),
        COMMAND_PUBLISH_TIMEOUT_MS,
        `the broker did not acknowledge it within ${COMMAND_PUBLISH_TIMEOUT_MS}ms`,
      );
    } catch (error: unknown) {
      throw new UnconfirmedCommandError(
        ApiErrorCode.HardwareUnreachable,
        `Could not send ${description} to "${nodeId}": ${describeError(error)}`,
      );
    }
  }

  // Refused locally, so a click on a follower's UI cannot manufacture a CONTROLLER_CONFLICT alarm.
  private refuseIfFollower(action: string): void {
    if (this.isLeader) return;
    throw new HardwareError(
      ApiErrorCode.ControllerIsFollower,
      `This server is a follower and cannot ${action}. Promote it first.`,
    );
  }

  private async dispatch(
    nodeId: NodeId,
    commands: readonly PinCommand[],
  ): Promise<void> {
    const client = this.requireClient();
    this.refuseIfKnownOffline(nodeId);

    const id = `${this.controllerId}-${++this.commandCount}`;
    const payload = buildGpioSet(
      { nodeId, now: this.clock.now() },
      id,
      this.controllerId,
      toGpioLines(commands),
      COMMAND_TTL_MS,
    );

    // Registered before the publish: a fast node can answer before `publishAsync` resolves.
    const acknowledgement = this.awaitAcknowledgement(id, nodeId, commands);

    try {
      await client.publishAsync(
        mqttTopics.gpioSet(nodeId),
        JSON.stringify(payload),
        mqttQos.gpioSet,
      );
    } catch (error: unknown) {
      this.abandonPendingCommand(id);
      throw new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        `Could not publish to "${nodeId}": ${describeError(error)}`,
      );
    }
    return acknowledgement;
  }

  private refuseUnlessHelloedFromThisEnvironment(nodeId: NodeId): void {
    if (this.nodesFromAnotherEnvironment.has(nodeId)) {
      throw new HardwareError(
        ApiErrorCode.NodeFromAnotherEnvironment,
        `Node "${nodeId}" said hello from another environment than this server's "${this.environment.name}", so nothing is sent to it`,
      );
    }
    if (this.nodesHelloedFromThisEnvironment.has(nodeId)) return;
    throw new HardwareError(
      ApiErrorCode.NodeAwaitingHello,
      `Node "${nodeId}" has not said hello as "${this.environment.name}" since this server started, so it is sent no command until it does`,
    );
  }

  // Production heartbeats a node known before its hello: holding back would fail every real node safe if the hello were lost.
  private mayHeartbeat(nodeId: NodeId): boolean {
    return (
      !this.environment.isVirtual ||
      this.nodesHelloedFromThisEnvironment.has(nodeId)
    );
  }

  // Only a positive offline: a node not yet heard from is left to the ack timeout.
  private refuseIfKnownOffline(nodeId: NodeId): void {
    if (this.isOnlineByNode.get(nodeId) !== false) return;
    throw new HardwareError(
      ApiErrorCode.NodeOffline,
      `Node "${nodeId}" is offline; its last will has fired`,
    );
  }

  private awaitAcknowledgement(
    id: string,
    nodeId: NodeId,
    commands: readonly PinCommand[],
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        reject(
          new HardwareError(
            ApiErrorCode.HardwareUnreachable,
            `Node "${nodeId}" did not acknowledge command ${id} within ${COMMAND_TIMEOUT_MS}ms`,
          ),
        );
      }, COMMAND_TIMEOUT_MS);
      this.pendingCommands.set(id, {
        nodeId,
        commands,
        resolve,
        reject,
        timer,
      });
    });
  }

  private abandonPendingCommand(id: string): void {
    const pending = this.pendingCommands.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingCommands.delete(id);
  }

  private route(topic: string, payload: Buffer, isRetained: boolean): void {
    const parsed = parseNodeTopic(topic);
    if (!parsed) return;

    if (isCommandTopicKind(parsed.kind)) {
      this.inspectCommand(
        topic,
        parsed.nodeId,
        parsed.kind,
        payload,
        isRetained,
      );
      return;
    }
    if (parsed.kind === 'heartbeat' || parsed.kind === 'unknown') {
      return;
    }

    const json = parseJson(payload);
    // `=== false`, not `!`: only the literal comparison narrows these unions under this config.
    if (json.ok === false) {
      const isEmpty = json.reason === EMPTY_PAYLOAD_REASON;
      if (isEmpty && isGpioStateTopic(parsed)) {
        this.receiveRetainedClear(parsed.nodeId, parsed.pin);
        return;
      }
      const isReplayedClear = isEmpty && isRetained;
      if (!isReplayedClear) {
        this.warnThrottled(
          `${parsed.nodeId}:${parsed.kind}:json`,
          `${topic}: ${json.reason}`,
        );
      }
      return;
    }

    const now = this.clock.now();
    const nodeId = parsed.nodeId;
    if (parsed.kind === 'hello') {
      this.recordEnvironmentOfHello(nodeId, json.value, now);
    }
    // Refused whole, readings too: a virtual environment's readings would drive production's rules, and the reverse.
    if (this.nodesFromAnotherEnvironment.has(nodeId)) return;
    this.knownNodes.add(nodeId);

    switch (parsed.kind) {
      case 'hello':
        return this.receiveHello(nodeId, json.value, now);
      case 'status':
        return this.receiveStatus(nodeId, json.value, now);
      case 'sample':
        return this.receiveSample(
          nodeId,
          parsed.sensorId ?? UNKNOWN_SENSOR_ID,
          json.value,
          now,
        );
      case 'gpio-state':
        return this.receiveGpioState(
          nodeId,
          parsed.pin ?? UNPARSED_PIN,
          json.value,
          isRetained,
        );
      case 'gpio-result':
        return this.receiveResult(nodeId, json.value);
      case 'alarm':
        return this.receiveAlarm(nodeId, json.value);
      case 'update-status':
        return this.receiveUpdateStatus(nodeId, json.value);
      case 'node-config-result':
        return this.receiveNodeConfigResult(nodeId, json.value);
    }
  }

  private recordEnvironmentOfHello(
    nodeId: NodeId,
    raw: Record<string, unknown>,
    now: Date,
  ): void {
    const nodeEnvironment = readHelloEnvironment(raw);
    const serverEnvironment = this.environment.name;
    if (nodeEnvironment === serverEnvironment) {
      const isAcceptableHello = decodeHello(raw, nodeId, now).ok;
      if (!isAcceptableHello) return;
      this.nodesFromAnotherEnvironment.delete(nodeId);
      this.nodesHelloedFromThisEnvironment.add(nodeId);
      this.forgetHelloWait(nodeId);
      return;
    }
    if (this.nodesFromAnotherEnvironment.has(nodeId)) return;
    this.nodesFromAnotherEnvironment.add(nodeId);
    this.forgetRefusedNode(nodeId, now);
    this.logger.error(
      `Refused node "${nodeId}": its hello says environment "${nodeEnvironment}", and this server is "${serverEnvironment}". ` +
        `Nothing from it is ingested, and no heartbeat or command is sent to it, until it says hello as "${serverEnvironment}".`,
    );
  }

  // Its status and gpio/state are dropped from now on, so what it last said would otherwise stay live.
  private forgetRefusedNode(nodeId: NodeId, now: Date): void {
    this.knownNodes.delete(nodeId);
    this.nodesHelloedFromThisEnvironment.delete(nodeId);
    this.forgetHelloWait(nodeId);
    this.isOnlineByNode.delete(nodeId);
    this.acceptedAgentVersionByNode.delete(nodeId);
    this.forgetLastReports(nodeId);
    this.availability.next({ nodeId, online: false, at: now });
  }

  private receiveHello(
    nodeId: NodeId,
    raw: Record<string, unknown>,
    now: Date,
  ): void {
    const hello = this.unwrapOrWarn(
      decodeHello(raw, nodeId, now),
      `${nodeId}:hello`,
      `Rejected hello from "${nodeId}"`,
    );
    if (hello) this.hello.next(hello);
  }

  private receiveStatus(
    nodeId: NodeId,
    raw: Record<string, unknown>,
    now: Date,
  ): void {
    const availability = this.unwrapOrWarn(
      decodeStatus(raw, nodeId, now),
      `${nodeId}:status`,
      `Rejected status from "${nodeId}"`,
    );
    if (!availability) return;
    this.isOnlineByNode.set(nodeId, availability.online);
    // Stale is not off: a dropped node's pins become unknown.
    if (!availability.online) this.forgetLastReports(nodeId);
    this.availability.next(availability);
  }

  private receiveSample(
    nodeId: NodeId,
    sensorId: string,
    raw: Record<string, unknown>,
    now: Date,
  ): void {
    const refusal = decodeSensorRefusal(raw, nodeId, sensorId, now);
    if (refusal) {
      this.sensorRefusals.next(refusal);
      return;
    }
    const sample = this.unwrapOrWarn(
      decodeSample(raw, nodeId, sensorId, now),
      `${nodeId}:sample`,
      `Dropped sample from "${nodeId}"`,
    );
    if (sample) this.samples.next(sample);
  }

  // Live as well as replayed: the broker sets the retain flag only on a new subscription's replay.
  private receiveRetainedClear(nodeId: NodeId, pin: number): void {
    this.lastReports.delete(toPinKey(nodeId, pin));
  }

  private receiveGpioState(
    nodeId: NodeId,
    pin: number,
    raw: Record<string, unknown>,
    isRetained: boolean,
  ): void {
    const state = this.unwrapOrWarn(
      decodeGpioState(raw, pin),
      `${nodeId}:state`,
      `Rejected gpio/state from "${nodeId}"`,
    );
    if (!state) return;
    const pinKey = toPinKey(nodeId, state.pin);
    const report: PinStateReport = {
      nodeId,
      pin: state.pin,
      level: state.level,
      known: state.known,
      observedAt: state.observedAt,
      live: !isRetained,
    };
    this.lastReports.set(pinKey, report);
    this.pinStates.next(report);
  }

  private receiveResult(nodeId: NodeId, raw: Record<string, unknown>): void {
    const result = this.unwrapOrWarn(
      decodeResult(raw),
      `${nodeId}:result`,
      `Rejected gpio/result from "${nodeId}"`,
    );
    if (result) this.settle(nodeId, result);
  }

  private receiveAlarm(nodeId: NodeId, raw: Record<string, unknown>): void {
    const alarm = this.unwrapOrWarn(
      decodeAlarm(raw),
      `${nodeId}:alarm`,
      `Rejected alarm from "${nodeId}"`,
    );
    if (!alarm) return;
    this.logAlarm(nodeId, alarm.code, alarm.severity, alarm.message);
    if (alarm.code === AlarmCode.SettingsNotApplied) {
      this.settingsProblems.next({ nodeId, message: alarm.message });
    }
  }

  private receiveNodeConfigResult(
    nodeId: NodeId,
    raw: Record<string, unknown>,
  ): void {
    const result = this.unwrapOrWarn(
      decodeNodeConfigResult(raw),
      `${nodeId}:config-result`,
      `Rejected config/result from "${nodeId}"`,
    );
    if (!result) return;
    this.nodeConfigResults.next({
      nodeId,
      id: result.id,
      revision: result.revision,
      accepted: result.accepted,
      reason: result.reason ?? null,
      refusedPins: result.refusedPins ?? [],
    });
  }

  private receiveUpdateStatus(
    nodeId: NodeId,
    raw: Record<string, unknown>,
  ): void {
    const status = this.unwrapOrWarn(
      decodeUpdateStatus(raw),
      `${nodeId}:update-status`,
      `Rejected update/status from "${nodeId}"`,
    );
    if (!status) return;
    this.updateStatuses.next({
      nodeId,
      id: status.id,
      state: status.state,
      reason: status.reason ?? null,
    });
  }

  private unwrapOrWarn<T>(
    decoded: Decoded<T>,
    warnKey: string,
    rejection: string,
  ): T | undefined {
    if (decoded.ok === false) {
      this.warnThrottled(warnKey, `${rejection}: ${decoded.reason}`);
      return undefined;
    }
    return decoded.value;
  }

  private settle(nodeId: NodeId, result: GpioResultPayload): void {
    const command = this.pendingCommands.get(result.id);
    if (!command) {
      // Timed out already, or issued by another controller: worth knowing, not acting on.
      this.logger.debug(`Unmatched gpio/result ${result.id} from "${nodeId}"`);
      return;
    }
    clearTimeout(command.timer);
    this.pendingCommands.delete(result.id);

    const mismatch = verifyResult(result, command.commands);
    if (mismatch) {
      this.logAlarm(
        nodeId,
        AlarmCode.ReadbackMismatch,
        'critical',
        mismatch.reason,
      );
      command.reject(
        new HardwareError(ApiErrorCode.ReadbackMismatch, mismatch.reason),
      );
      return;
    }
    command.resolve();
  }

  // Judged by ownership, never the retain flag: see the retained-command trap in docs.
  private inspectCommand(
    topic: string,
    nodeId: NodeId,
    kind: CommandTopicKind,
    payload: Buffer,
    isRetained: boolean,
  ): void {
    // Reacting to the clear itself would become a publish loop against ourselves.
    if (isEmptyPayload(payload)) {
      return;
    }

    const json = parseJson(payload);
    if (json.ok === false) {
      if (isRetained) {
        this.clearRetainedCommand(topic, nodeId, `unparseable ${kind}`);
      }
      return;
    }

    const issuer = readCommandIssuer(kind, json.value);
    if (issuer === this.controllerId) return;

    if (!this.isFirstInWindow(`conflict:${topic}`, CONFLICT_ALARM_WINDOW_MS)) {
      return;
    }
    this.logAlarm(
      nodeId,
      AlarmCode.ControllerConflict,
      'critical',
      `Foreign ${kind} on ${topic} issued by "${String(issuer)}"` +
        `${isRetained ? ' (delivered RETAINED)' : ''} - this server is the only legitimate publisher`,
    );
    this.clearRetainedCommand(topic, nodeId, kind);
  }

  private clearRetainedCommand(
    topic: string,
    nodeId: NodeId,
    description: string,
  ): void {
    this.client?.publish(topic, '', CLEAR_RETAINED_OPTIONS, (error) => {
      if (error) {
        this.logger.error(
          `Failed to clear the retained ${description} on ${topic}: ${error.message}`,
        );
        return;
      }
      this.logger.warn(
        `Cleared the retained slot on ${topic} (${description}, node "${nodeId}")`,
      );
    });
  }

  private isFirstInWindow(key: string, windowMs: number): boolean {
    const nowMs = this.clock.now().getTime();
    const last = this.lastActedAt.get(key);
    if (last !== undefined && nowMs - last < windowMs) return false;
    this.lastActedAt.set(key, nowMs);
    return true;
  }

  private forgetLastReports(nodeId: NodeId): void {
    // A relay may have failed safe since, so seeding a new device from it would be a guess.
    for (const pinKey of this.lastReports.keys()) {
      if (isPinKeyOfNode(pinKey, nodeId)) this.lastReports.delete(pinKey);
    }
  }

  // Leader only, like the will: a follower's retained status would speak for the server nodes obey.
  private async announceOnline(client: MqttClient): Promise<void> {
    if (!this.isLeader) return;
    try {
      await this.publishServerStatus(client, 'online');
    } catch (error: unknown) {
      this.logger.warn(
        `Could not announce the server as online: ${describeError(error)}`,
      );
    }
  }

  private async publishServerStatus(
    client: MqttClient,
    state: 'online' | 'offline',
  ): Promise<void> {
    await client.publishAsync(
      mqttTopics.serverStatus,
      JSON.stringify(buildStatus('server', state, this.clock.now())),
      mqttQos.serverStatus,
    );
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    if (!this.isLeader) {
      // A heartbeat grants the right to command; from a follower, nodes would obey two controllers.
      this.logger.log(
        'Follower: not heartbeating, so no node will bind to this server',
      );
      return;
    }
    this.heartbeatTimer = setInterval(
      () => this.publishHeartbeats(),
      HEARTBEAT_INTERVAL_MS,
    );
  }

  private publishHeartbeats(): void {
    const client = this.client;
    if (!client) return;
    for (const nodeId of this.knownNodes) {
      if (!this.mayHeartbeat(nodeId)) continue;
      client.publish(
        mqttTopics.heartbeat(nodeId),
        JSON.stringify(this.buildHeartbeat(nodeId)),
        mqttQos.heartbeat,
      );
    }
    this.countHeartbeatsAwaitingHello();
    this.askAgainForOverdueHellos(client);
  }

  private countHeartbeatsAwaitingHello(): void {
    for (const nodeId of this.knownNodes) {
      if (this.nodesHelloedFromThisEnvironment.has(nodeId)) continue;
      const counted = this.heartbeatsAwaitingHelloByNode.get(nodeId) ?? 0;
      this.heartbeatsAwaitingHelloByNode.set(nodeId, counted + 1);
    }
  }

  // Once per node per connect: a node known only from a stale retained status never answers, and must not draw an `online` every minute.
  private askAgainForOverdueHellos(client: MqttClient): void {
    if (!client.connected) return;
    const overdueNodes = [...this.heartbeatsAwaitingHelloByNode]
      .filter(([nodeId, heartbeats]) => this.isHelloOverdue(nodeId, heartbeats))
      .map(([nodeId]) => nodeId);
    if (overdueNodes.length === 0) return;
    for (const nodeId of overdueNodes) this.nodesAskedAgainForHello.add(nodeId);
    this.logger.warn(
      `No hello from ${overdueNodes.join(', ')} for ${HELLO_WAIT_BEFORE_ASKING_AGAIN_MS / 1000}s, and commands wait for one; announcing the server online again to draw it`,
    );
    void this.announceOnline(client);
  }

  private isHelloOverdue(nodeId: NodeId, heartbeats: number): boolean {
    return (
      heartbeats >= HEARTBEATS_BEFORE_ASKING_AGAIN_FOR_HELLO &&
      !this.nodesAskedAgainForHello.has(nodeId)
    );
  }

  private restartHelloWaits(): void {
    this.heartbeatsAwaitingHelloByNode.clear();
    this.nodesAskedAgainForHello.clear();
  }

  private forgetHelloWait(nodeId: NodeId): void {
    this.heartbeatsAwaitingHelloByNode.delete(nodeId);
    this.nodesAskedAgainForHello.delete(nodeId);
  }

  private buildHeartbeat(nodeId: NodeId): HeartbeatPayload {
    return {
      schema: MQTT_SCHEMAS.heartbeat,
      node: nodeId,
      ts: this.clock.now().toISOString(),
      controller: this.controllerId,
      epoch: this.epoch,
      agentVersion: this.acceptedAgentVersionByNode.get(nodeId) ?? null,
    };
  }

  private logAlarm(
    nodeId: NodeId,
    code: string,
    severity: string,
    message: string,
  ): void {
    const line = `[${nodeId}] ${code}: ${message}`;
    if (severity === 'critical') {
      this.logger.error(line);
      return;
    }
    if (severity === 'warning') {
      this.logger.warn(line);
      return;
    }
    this.logger.log(line);
  }

  private warnThrottled(key: string, message: string): void {
    if (this.isFirstInWindow(key, WARN_THROTTLE_MS)) {
      this.logger.warn(message);
      return;
    }
    this.logger.debug(message);
  }

  // mqtt.js keeps a QoS 1 publish made while disconnected and sends it on reconnect, past its expiry.
  private requireConnectedClient(): MqttClient {
    const client = this.requireClient();
    if (!client.connected) {
      throw new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        `Not connected to the broker (${MQTT_ROOT}), so nothing was sent`,
      );
    }
    return client;
  }

  private requireClient(): MqttClient {
    if (!this.client) {
      // Never queue a burner command for an unknown future.
      throw new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        `No MQTT connection (${MQTT_ROOT})`,
      );
    }
    return this.client;
  }
}

function isGpioStateTopic(
  parsed: ParsedTopic,
): parsed is ParsedTopic & { pin: number } {
  return parsed.kind === 'gpio-state' && parsed.pin !== undefined;
}
