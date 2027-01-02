import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect } from 'mqtt';
import {
  AgentApp,
  AlarmCode,
  ApiErrorCode,
  MQTT_SCHEMAS,
  mqttQos,
  mqttTopics,
  UpdateState,
} from '@tempestas/domain';
import { firstValueFrom } from 'rxjs';
import { FixedClock } from '../common/clock';
import { EnvironmentSetting } from '../common/environment-setting';
import {
  HEARTBEAT_INTERVAL_MS,
  HELLO_WAIT_BEFORE_ASKING_AGAIN_MS,
  MqttHardwareService,
} from './mqtt-hardware.service';
import {
  HardwareError,
  UnconfirmedCommandError,
  type NodeAvailability,
  type NodeConfigOrder,
  type UpdateOrder,
} from './hardware.service';
import {
  buildHelloPayload,
  FakeBrokerClient,
} from './fake-broker-client.fixtures';
import {
  BrokerEnvironmentRefusedError,
  type BrokerEnvironmentCheck,
} from './broker-environment-check';

vi.mock('mqtt', () => ({ connect: vi.fn() }));

const NOW = new Date('2026-11-21T12:00:00Z');

async function settlePendingWork(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('MqttHardwareService on a broker connect', () => {
  let brokerClient: FakeBrokerClient;
  let service: MqttHardwareService;

  beforeEach(() => {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
    service = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: 'leader' }),
      new FixedClock(NOW),
    );
    service.onApplicationBootstrap();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('subscribes to every node before announcing online', async () => {
    brokerClient.connectToBroker();
    await settlePendingWork();

    expect(brokerClient.subscribeAsync).toHaveBeenCalledWith(
      mqttTopics.allNodes,
      expect.anything(),
    );
    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
  });

  it('announces online once the subscription is acknowledged, so the answering hellos are caught', async () => {
    brokerClient.connectToBroker();
    await settlePendingWork();

    brokerClient.acknowledgeSubscribe();
    await settlePendingWork();

    expect(brokerClient.hasAnnouncedServerStatus()).toBe(true);
  });

  it('still announces online when the subscribe is refused, because the server is connected and heartbeating', async () => {
    brokerClient.connectToBroker();
    await settlePendingWork();

    brokerClient.refuseSubscribe(new Error('Subscribe error: Not authorized'));
    await settlePendingWork();

    expect(brokerClient.hasAnnouncedServerStatus()).toBe(true);
  });

  it('drops the announcement when the connection is lost before the SUBACK, so it cannot replay ahead of the next subscribe', async () => {
    brokerClient.connectToBroker();
    await settlePendingWork();

    brokerClient.loseConnection();
    await settlePendingWork();

    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
  });

  it('leaves the announcement to the newest connect when a reconnect overtakes a slow subscribe', async () => {
    brokerClient.connectToBroker();
    await settlePendingWork();
    brokerClient.connectToBroker();
    await settlePendingWork();

    brokerClient.acknowledgeSubscribe();
    await settlePendingWork();
    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);

    brokerClient.acknowledgeSubscribe();
    await settlePendingWork();
    expect(brokerClient.publishedTopics).toEqual([mqttTopics.serverStatus]);
  });

  it('turns off the library resubscribe, which would acknowledge a reconnect subscribe before the SUBACK', () => {
    expect(connect).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ resubscribe: false }),
    );
  });
});

describe('MqttHardwareService server status by role', () => {
  let brokerClient: FakeBrokerClient;
  let startedService: MqttHardwareService | undefined;

  function startService(role: string): MqttHardwareService {
    const service = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: role }),
      new FixedClock(NOW),
    );
    service.onApplicationBootstrap();
    startedService = service;
    return service;
  }

  async function connectAndAcknowledgeSubscribe(): Promise<void> {
    brokerClient.connectToBroker();
    await settlePendingWork();
    brokerClient.acknowledgeSubscribe();
    await settlePendingWork();
  }

  beforeEach(() => {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
  });

  afterEach(async () => {
    await startedService?.onModuleDestroy();
    startedService = undefined;
  });

  it('a leader announces online on connect and offline on a clean shutdown', async () => {
    const service = startService('leader');
    await connectAndAcknowledgeSubscribe();

    await service.onModuleDestroy();

    expect(brokerClient.publishedServerStates).toEqual(['online', 'offline']);
  });

  it("a follower announces nothing on connect, so it cannot cover a crashed leader's will", async () => {
    startService('follower');
    await connectAndAcknowledgeSubscribe();

    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
  });

  it('a follower announces nothing on a clean shutdown, so its restart does not tell nodes the server is gone', async () => {
    const service = startService('follower');
    await connectAndAcknowledgeSubscribe();

    await service.onModuleDestroy();

    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
    expect(brokerClient.endAsync).toHaveBeenCalled();
  });

  it("a follower registers no will, so a crash leaves the leader's status standing", () => {
    startService('follower');

    expect(connect).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.not.objectContaining({ will: expect.anything() }),
    );
  });

  it('a follower asks every node for a hello once its subscription is acknowledged', async () => {
    startService('follower');
    brokerClient.connectToBroker();
    await settlePendingWork();
    expect(brokerClient.publishedTopics).toEqual([]);

    brokerClient.acknowledgeSubscribe();
    await settlePendingWork();

    expect(brokerClient.publishAsync).toHaveBeenCalledWith(
      mqttTopics.helloRequest,
      expect.any(String),
      mqttQos.helloRequest,
    );
    expect(brokerClient.publishedHelloRequests[0]).toMatchObject({
      schema: MQTT_SCHEMAS.helloRequest,
      node: 'server',
      requestedBy: expect.stringMatching(/^nestjs-/),
    });
  });

  it('a follower asks again on every reconnect, since a node may have rebooted meanwhile', async () => {
    startService('follower');
    await connectAndAcknowledgeSubscribe();
    brokerClient.loseConnectionWithNothingPending();
    await connectAndAcknowledgeSubscribe();

    expect(brokerClient.publishedHelloRequests).toHaveLength(2);
    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
  });

  it('a follower that cannot ask carries on, so a broker hiccup does not crash the server', async () => {
    startService('follower');
    brokerClient.publishAsync.mockRejectedValueOnce(
      new Error('Publish error: Not authorized'),
    );

    await expect(connectAndAcknowledgeSubscribe()).resolves.toBeUndefined();
    expect(brokerClient.publishAsync).toHaveBeenCalledTimes(1);
    expect(brokerClient.hasAnnouncedServerStatus()).toBe(false);
  });

  it('a follower publishes hello requests and nothing else, whatever it is asked for and however it stops', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const service = startService('follower');
    await connectAndAcknowledgeSubscribe();
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    vi.advanceTimersByTime(3 * HEARTBEAT_INTERVAL_MS);

    const refusals = await Promise.allSettled([
      service.setPin('patji', { pin: 5, level: 0 }),
      service.setPin('patji', { pin: 5, level: 1 }),
      service.sendUpdate('patji', ORDER),
      service.sendNodeConfig('patji', CONFIG_ORDER),
      service.sendReboot('patji', 'reboot-1'),
    ]);
    await service.onModuleDestroy();
    vi.useRealTimers();

    for (const refusal of refusals) {
      expect(refusal).toMatchObject({
        status: 'rejected',
        reason: { code: ApiErrorCode.ControllerIsFollower },
      });
    }
    expect(brokerClient.publishedTopics).toEqual([mqttTopics.helloRequest]);
    expect(brokerClient.publish).not.toHaveBeenCalled();
  });

  it("a leader never asks on the follower's topic: its online already draws the hellos", async () => {
    startService('leader');
    await connectAndAcknowledgeSubscribe();

    expect(brokerClient.publishedTopics).toEqual([mqttTopics.serverStatus]);
  });
});

const ORDER: UpdateOrder = {
  id: '6f1c9e1e-8f7e-4a43-9c55-0d6f1d9b2b11',
  app: AgentApp.Linux,
  version: '1.1.1',
  manifestUrl:
    'http://elantris:7000/api/agent-releases/agent-linux/1.1.1/manifest.json',
  manifestSha256: 'b'.repeat(64),
};

describe('MqttHardwareService updates', () => {
  let brokerClient: FakeBrokerClient;

  function startService(role: string): MqttHardwareService {
    const service = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: role }),
      new FixedClock(NOW),
    );
    service.onApplicationBootstrap();
    return service;
  }

  beforeEach(() => {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
  });

  it('publishes the update on the node topic, never retained', async () => {
    const service = startService('leader');
    brokerClient.connected = true;
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

    await service.sendUpdate('patji', ORDER);

    const [topic, body, options] = brokerClient.publishAsync.mock
      .calls[0] as unknown as [string, string, unknown];
    expect(topic).toBe(mqttTopics.update('patji'));
    expect(options).toEqual(mqttQos.update);
    expect(JSON.parse(body)).toMatchObject({
      schema: MQTT_SCHEMAS.update,
      id: ORDER.id,
      version: '1.1.1',
      manifestUrl: ORDER.manifestUrl,
    });
    await service.onModuleDestroy();
  });

  it('refuses to send an update from a follower', async () => {
    const service = startService('follower');

    await expect(service.sendUpdate('patji', ORDER)).rejects.toMatchObject({
      code: ApiErrorCode.ControllerIsFollower,
    });
    expect(brokerClient.publishAsync).not.toHaveBeenCalled();
    await service.onModuleDestroy();
  });

  it('refuses while the broker is disconnected, as mqtt.js would hold the command and send it late', async () => {
    const service = startService('leader');
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

    await expect(service.sendUpdate('patji', ORDER)).rejects.toSatisfy(
      (error) =>
        error instanceof HardwareError &&
        !(error instanceof UnconfirmedCommandError) &&
        error.code === ApiErrorCode.HardwareUnreachable,
    );
    expect(brokerClient.publishAsync).not.toHaveBeenCalled();
    await service.onModuleDestroy();
  });

  it('gives up on a publish the broker never acknowledges', async () => {
    vi.useFakeTimers();
    const service = startService('leader');
    brokerClient.connected = true;
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    brokerClient.publishAsync.mockImplementationOnce(
      () => new Promise(() => undefined),
    );

    const sending = service.sendUpdate('patji', ORDER);
    const refused = expect(sending).rejects.toSatisfy(
      (error) =>
        error instanceof UnconfirmedCommandError &&
        error.code === ApiErrorCode.HardwareUnreachable &&
        error.message.includes('did not acknowledge'),
    );
    await vi.advanceTimersByTimeAsync(5_000);

    await refused;
    vi.useRealTimers();
    await service.onModuleDestroy();
  });

  it('passes on what a node reports about its update', async () => {
    const service = startService('leader');
    const reported = firstValueFrom(service.updateStatuses$);

    brokerClient.deliver(mqttTopics.updateStatus('patji'), {
      schema: MQTT_SCHEMAS.updateStatus,
      node: 'patji',
      ts: NOW.toISOString(),
      id: ORDER.id,
      state: UpdateState.Installing,
    });

    await expect(reported).resolves.toEqual({
      nodeId: 'patji',
      id: ORDER.id,
      state: UpdateState.Installing,
      reason: null,
    });
    await service.onModuleDestroy();
  });
});

const CONFIG_ORDER: NodeConfigOrder = {
  id: '6c1b0f5e-1d1a-4c55-9a3e-2f1d7e0b9a01',
  revision: 2,
  sensor: { kind: 'scd4x', sampleIntervalS: 10 },
  lines: [{ pin: 20, failsafe: 1 }],
  deadManS: 600,
  boardSettings: { isI2cOn: true, oneWirePin: 17 },
};

describe('MqttHardwareService node configuration', () => {
  let brokerClient: FakeBrokerClient;

  function startService(role: string): MqttHardwareService {
    const service = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: role }),
      new FixedClock(NOW),
    );
    service.onApplicationBootstrap();
    return service;
  }

  beforeEach(() => {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
  });

  it('publishes the configuration on the node topic, never retained', async () => {
    const service = startService('leader');
    brokerClient.connected = true;
    brokerClient.deliver(
      mqttTopics.hello('taldain'),
      buildHelloPayload({ node: 'taldain' }),
    );

    await service.sendNodeConfig('taldain', CONFIG_ORDER);

    const [topic, body, options] = brokerClient.publishAsync.mock
      .calls[0] as unknown as [string, string, unknown];
    expect(topic).toBe(mqttTopics.nodeConfig('taldain'));
    expect(options).toEqual(mqttQos.nodeConfig);
    expect(JSON.parse(body)).toMatchObject({
      schema: MQTT_SCHEMAS.nodeConfig,
      id: CONFIG_ORDER.id,
      revision: 2,
      lines: [{ pin: 20, failsafe: 1 }],
      deadManS: 600,
      boardSettings: { isI2cOn: true, oneWirePin: 17 },
    });
    await service.onModuleDestroy();
  });

  // Exactly what a node on contract 1.5 or 1.6 was sent before the dead-man and the board settings existed.
  it('publishes neither field for an order that carries neither', async () => {
    const service = startService('leader');
    brokerClient.connected = true;
    brokerClient.deliver(
      mqttTopics.hello('taldain'),
      buildHelloPayload({ node: 'taldain' }),
    );

    await service.sendNodeConfig('taldain', {
      ...CONFIG_ORDER,
      deadManS: null,
      boardSettings: null,
    });

    const [, body] = brokerClient.publishAsync.mock
      .calls[0] as unknown as string[];
    expect(Object.keys(JSON.parse(body)).sort()).toEqual([
      'expiresAt',
      'id',
      'issuedBy',
      'lines',
      'node',
      'revision',
      'schema',
      'sensor',
      'ts',
    ]);
    await service.onModuleDestroy();
  });

  it('refuses to configure a node from a follower', async () => {
    const service = startService('follower');

    await expect(
      service.sendNodeConfig('taldain', CONFIG_ORDER),
    ).rejects.toMatchObject({ code: ApiErrorCode.ControllerIsFollower });
    expect(brokerClient.publishAsync).not.toHaveBeenCalled();
    await service.onModuleDestroy();
  });

  it('passes on what a node answers', async () => {
    const service = startService('leader');
    const answered = firstValueFrom(service.nodeConfigResults$);

    brokerClient.deliver(mqttTopics.nodeConfigResult('taldain'), {
      schema: MQTT_SCHEMAS.nodeConfigResult,
      node: 'taldain',
      ts: NOW.toISOString(),
      id: CONFIG_ORDER.id,
      revision: 2,
      accepted: false,
      reason: 'it names pins this node will not claim',
      refusedPins: [{ pin: 20, reason: 'BCM 20: busy' }],
    });

    await expect(answered).resolves.toEqual({
      nodeId: 'taldain',
      id: CONFIG_ORDER.id,
      revision: 2,
      accepted: false,
      reason: 'it names pins this node will not claim',
      refusedPins: [{ pin: 20, reason: 'BCM 20: busy' }],
    });
    await service.onModuleDestroy();
  });

  it('passes on a node that could not apply its saved settings', async () => {
    const service = startService('leader');
    const reported = firstValueFrom(service.settingsProblems$);

    brokerClient.deliver(mqttTopics.alarm('taldain'), {
      schema: MQTT_SCHEMAS.alarm,
      node: 'taldain',
      ts: NOW.toISOString(),
      code: AlarmCode.SettingsNotApplied,
      severity: 'critical',
      message: "could not claim the saved settings' lines, so it started bare",
    });

    await expect(reported).resolves.toEqual({
      nodeId: 'taldain',
      message: "could not claim the saved settings' lines, so it started bare",
    });
    await service.onModuleDestroy();
  });
});

describe('MqttHardwareService heartbeats', () => {
  let brokerClient: FakeBrokerClient;
  let service: MqttHardwareService;

  function storeEachHello(): void {
    service.hello$.subscribe((accepted) =>
      service.recordAcceptedHello(accepted),
    );
  }

  async function sendHeartbeats(): Promise<Record<string, unknown>[]> {
    brokerClient.publish.mockClear();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    return brokerClient.publish.mock.calls
      .filter(([topic]) => topic === mqttTopics.heartbeat('patji'))
      .map(([, body]) => JSON.parse(body as string));
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
    service = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: 'leader' }),
      new FixedClock(NOW),
    );
    service.onApplicationBootstrap();
    brokerClient.connectToBroker();
    await vi.advanceTimersByTimeAsync(0);
    brokerClient.acknowledgeSubscribe();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    vi.useRealTimers();
  });

  it('names the agent version once the registry has stored its hello', async () => {
    storeEachHello();
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

    const [heartbeat] = await sendHeartbeats();

    expect(heartbeat).toMatchObject({
      schema: MQTT_SCHEMAS.heartbeat,
      node: 'patji',
      agentVersion: '1.2.0',
    });
  });

  it('names no version for a hello the registry has not stored', async () => {
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

    const [heartbeat] = await sendHeartbeats();

    expect(heartbeat.agentVersion).toBeNull();
  });

  it('moves on to the new release once its hello is stored', async () => {
    storeEachHello();
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ agentVersion: '1.1.0' }),
    );
    const [beforeUpdate] = await sendHeartbeats();
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ agentVersion: '1.2.0', bootId: 'boot-2' }),
    );

    const [afterUpdate] = await sendHeartbeats();

    expect(beforeUpdate.agentVersion).toBe('1.1.0');
    expect(afterUpdate.agentVersion).toBe('1.2.0');
  });

  it('keeps naming the last stored version when a later hello is refused', async () => {
    storeEachHello();
    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ agentVersion: '1.2.1', bootId: '' }),
    );

    const [heartbeat] = await sendHeartbeats();

    expect(heartbeat.agentVersion).toBe('1.2.0');
  });
});

describe('MqttHardwareService in a virtual environment', () => {
  let brokerClient: FakeBrokerClient;
  let startedService: MqttHardwareService | undefined;

  function createService(
    environment: string,
    checkBrokerEnvironment: BrokerEnvironmentCheck,
  ): MqttHardwareService {
    const config = new ConfigService({
      CONTROLLER_ROLE: 'leader',
      TEMPESTAS_ENVIRONMENT: environment,
      MQTT_URL: 'mqtt://elantris:1883',
      MQTT_USERNAME: 'tempestas-server',
      MQTT_PASSWORD: 'staging-password',
    });
    const service = new MqttHardwareService(
      config,
      new FixedClock(NOW),
      new EnvironmentSetting(config),
      checkBrokerEnvironment,
    );
    startedService = service;
    return service;
  }

  beforeEach(() => {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockClear();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
  });

  afterEach(async () => {
    await startedService?.onModuleDestroy();
    startedService = undefined;
  });

  it('refuses to start on a broker not marked for its environment, before saying anything to it', async () => {
    const service = createService('staging', async () => {
      throw new BrokerEnvironmentRefusedError('no retained marker arrived');
    });

    await expect(service.onApplicationBootstrap()).rejects.toThrow(
      /Refusing to start: this server is the virtual environment "staging", and mqtt:\/\/elantris:1883 is not its broker \(no retained marker arrived\)/,
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it('connects, will and all, once the broker proves it carries its own name', async () => {
    const checkBrokerEnvironment = vi.fn(async () => undefined);
    const service = createService('staging', checkBrokerEnvironment);

    await service.onApplicationBootstrap();

    expect(checkBrokerEnvironment).toHaveBeenCalledWith(
      'mqtt://elantris:1883',
      {
        clientId: expect.stringMatching(/^tempestas-server-/),
        username: 'tempestas-server',
        password: 'staging-password',
      },
      'staging',
    );
    expect(connect).toHaveBeenCalledWith(
      'mqtt://elantris:1883',
      expect.objectContaining({ will: expect.anything() }),
    );
  });

  // Only the exact name production is real, so a real controller misnamed `prod` is refused by its own broker.
  it('checks the broker of a server misnamed prod, as of any virtual one', async () => {
    const service = createService('prod', async () => {
      throw new BrokerEnvironmentRefusedError('no retained marker arrived');
    });

    await expect(service.onApplicationBootstrap()).rejects.toThrow(
      /virtual environment "prod"/,
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it('never checks the broker of a real server, so production starts exactly as before', async () => {
    const checkBrokerEnvironment = vi.fn(async () => undefined);
    const service = createService('production', checkBrokerEnvironment);

    await service.onApplicationBootstrap();

    expect(checkBrokerEnvironment).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe('MqttHardwareService refusing a node from another environment', () => {
  let brokerClient: FakeBrokerClient;
  let service: MqttHardwareService;

  function startService(environment: string): void {
    const config = new ConfigService({
      CONTROLLER_ROLE: 'leader',
      TEMPESTAS_ENVIRONMENT: environment,
    });
    service = new MqttHardwareService(
      config,
      new FixedClock(NOW),
      new EnvironmentSetting(config),
      async () => undefined,
    );
    void service.onApplicationBootstrap();
  }

  function collectHellos(): string[] {
    const accepted: string[] = [];
    service.hello$.subscribe((hello) => accepted.push(hello.nodeId));
    return accepted;
  }

  function collectSamples(): string[] {
    const ingested: string[] = [];
    service.samples$.subscribe((sample) => ingested.push(sample.nodeId));
    return ingested;
  }

  function deliverSample(): void {
    brokerClient.deliver(mqttTopics.sample('patji', 'air'), {
      schema: MQTT_SCHEMAS.sample,
      node: 'patji',
      ts: NOW.toISOString(),
      sensor: 'air',
      measurements: {
        co2Ppm: { value: null, valid: false, unit: 'ppm' },
        tempC: { value: -12, valid: true, unit: 'C' },
        humidityPct: { value: null, valid: false, unit: '%' },
      },
      sensorStatus: { ok: true, consecutiveFailures: 0, lastSuccessTs: null },
    });
  }

  async function heartbeatTargets(): Promise<string[]> {
    brokerClient.publish.mockClear();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    return brokerClient.publish.mock.calls.map(([topic]) => topic as string);
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
  });

  async function connectToBroker(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    brokerClient.connectToBroker();
    await vi.advanceTimersByTimeAsync(0);
    brokerClient.acknowledgeSubscribe();
    await vi.advanceTimersByTimeAsync(0);
  }

  afterEach(async () => {
    await service.onModuleDestroy();
    vi.useRealTimers();
  });

  it("refuses a virtual environment's agent on a real server, and everything it sends after", async () => {
    startService('production');
    await connectToBroker();
    const hellos = collectHellos();
    const samples = collectSamples();

    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'staging' }),
    );
    deliverSample();

    expect(hellos).toEqual([]);
    expect(samples).toEqual([]);
    expect(await heartbeatTargets()).not.toContain(
      mqttTopics.heartbeat('patji'),
    );
  });

  it('passes a refused temperature on as a refusal, never as a sample', async () => {
    startService('production');
    await connectToBroker();
    const samples = collectSamples();
    const refusals: string[] = [];
    service.sensorRefusals$.subscribe((refusal) =>
      refusals.push(`${refusal.sensorId}: ${refusal.reason}`),
    );

    brokerClient.deliver(mqttTopics.sample('patji', 'pipes'), {
      schema: MQTT_SCHEMAS.sample,
      node: 'patji',
      ts: NOW.toISOString(),
      sensor: 'pipes',
      measurements: {
        co2Ppm: { value: null, valid: false, unit: 'ppm' },
        tempC: {
          value: null,
          valid: false,
          unit: 'C',
          reason: 'PROBE_MISSING',
        },
        humidityPct: { value: null, valid: false, unit: '%' },
      },
      sensorStatus: { ok: false, consecutiveFailures: 0, lastSuccessTs: null },
    });

    expect(refusals).toEqual(['pipes: PROBE_MISSING']);
    expect(samples).toEqual([]);
  });

  it('forgets what a known node last said once it is refused, so its pins read unknown, not stale', async () => {
    startService('production');
    await connectToBroker();
    brokerClient.deliver(
      mqttTopics.hello('elantris'),
      buildHelloPayload({ node: 'elantris' }),
    );
    brokerClient.deliver(mqttTopics.gpioState('elantris', 20), {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'elantris',
      ts: NOW.toISOString(),
      pin: 20,
      level: 1,
      known: true,
    });
    const availability: NodeAvailability[] = [];
    service.availability$.subscribe((change) => availability.push(change));

    brokerClient.deliver(
      mqttTopics.hello('elantris'),
      buildHelloPayload({ node: 'elantris', environment: 'staging' }),
    );

    expect(service.lastPinReport('elantris', 20)).toBeNull();
    expect(availability).toEqual([
      { nodeId: 'elantris', online: false, at: NOW },
    ]);
  });

  it('forgets the last level of a line its node cleared, quietly, so a new device on that pin is not seeded from it', async () => {
    startService('production');
    await connectToBroker();
    brokerClient.deliver(
      mqttTopics.hello('elantris'),
      buildHelloPayload({ node: 'elantris' }),
    );
    for (const pin of [20, 21]) {
      brokerClient.deliver(mqttTopics.gpioState('elantris', pin), {
        schema: MQTT_SCHEMAS.gpioState,
        node: 'elantris',
        ts: NOW.toISOString(),
        pin,
        level: 1,
        known: true,
      });
    }
    const warn = vi.spyOn(Logger.prototype, 'warn');

    brokerClient.deliverRetainedClear(mqttTopics.gpioState('elantris', 21));

    expect(service.lastPinReport('elantris', 21)).toBeNull();
    expect(service.lastPinReport('elantris', 20)).toMatchObject({ level: 1 });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('still warns of a live empty payload on a topic other than a line state, which no node clears', async () => {
    startService('production');
    await connectToBroker();
    const warn = vi.spyOn(Logger.prototype, 'warn');

    brokerClient.deliverRetainedClear(mqttTopics.hello('elantris'));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('empty payload'));
    warn.mockRestore();
  });

  it('sends a refused node no command, so a virtual agent never takes orders from a real server', async () => {
    startService('production');
    await connectToBroker();
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'staging' }),
    );

    await expect(
      service.setPin('patji', { pin: 20, level: 0 }),
    ).rejects.toMatchObject({ code: ApiErrorCode.NodeFromAnotherEnvironment });
    await expect(service.sendUpdate('patji', ORDER)).rejects.toMatchObject({
      code: ApiErrorCode.NodeFromAnotherEnvironment,
    });
    expect(brokerClient.publishAsync).not.toHaveBeenCalledWith(
      mqttTopics.gpioSet('patji'),
      expect.anything(),
      expect.anything(),
    );
  });

  it("takes the node back once it says hello as this server's environment", async () => {
    startService('production');
    await connectToBroker();
    const hellos = collectHellos();
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'staging' }),
    );

    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    const samples = collectSamples();
    deliverSample();

    expect(hellos).toEqual(['patji']);
    expect(samples).toEqual(['patji']);
  });

  it('keeps the node refused when its next hello is one the server rejects', async () => {
    startService('production');
    await connectToBroker();
    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'staging' }),
    );

    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ schema: 'not-a-hello' }),
    );
    const samples = collectSamples();
    deliverSample();

    expect(samples).toEqual([]);
  });

  it('accepts a hello with no environment on a real server, as every agent before contract 1.4 sends', async () => {
    startService('production');
    await connectToBroker();
    const hellos = collectHellos();

    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

    expect(hellos).toEqual(['patji']);
  });

  it("refuses a real agent's hello on a virtual server, so a virtual environment never commands a real node", async () => {
    startService('staging');
    await connectToBroker();
    const hellos = collectHellos();

    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    brokerClient.deliver(
      mqttTopics.hello('greenhouse'),
      buildHelloPayload({ node: 'greenhouse', environment: 'staging' }),
    );

    expect(hellos).toEqual(['greenhouse']);
    await expect(
      service.setPin('patji', { pin: 20, level: 0 }),
    ).rejects.toMatchObject({ code: ApiErrorCode.NodeFromAnotherEnvironment });
  });

  it("refuses another virtual environment's node, not only production's", async () => {
    startService('staging');
    await connectToBroker();
    const hellos = collectHellos();
    const samples = collectSamples();

    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'layout-trial' }),
    );
    deliverSample();

    expect(hellos).toEqual([]);
    expect(samples).toEqual([]);
    await expect(
      service.setPin('patji', { pin: 20, level: 0 }),
    ).rejects.toMatchObject({ code: ApiErrorCode.NodeFromAnotherEnvironment });
  });

  it('refuses a node whose hello names an environment that is not a name at all', async () => {
    startService('production');
    await connectToBroker();
    const hellos = collectHellos();

    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'Production' }),
    );

    expect(hellos).toEqual([]);
  });

  // A real agent pointed at a virtual broker is trusted by nothing until its hello names this environment.
  it('neither heartbeats nor commands a node in a virtual environment before its hello names it', async () => {
    startService('staging');
    await connectToBroker();
    brokerClient.deliver(mqttTopics.gpioState('patji', 20), {
      schema: MQTT_SCHEMAS.gpioState,
      node: 'patji',
      ts: NOW.toISOString(),
      pin: 20,
      level: 1,
      known: true,
    });

    expect(await heartbeatTargets()).not.toContain(
      mqttTopics.heartbeat('patji'),
    );
    await expect(
      service.setPin('patji', { pin: 20, level: 0 }),
    ).rejects.toMatchObject({
      code: ApiErrorCode.NodeAwaitingHello,
      message: expect.stringContaining('has not said hello as "staging"'),
    });
    await expect(service.sendUpdate('patji', ORDER)).rejects.toMatchObject({
      code: ApiErrorCode.NodeAwaitingHello,
    });

    brokerClient.deliver(
      mqttTopics.hello('patji'),
      buildHelloPayload({ environment: 'staging' }),
    );

    expect(await heartbeatTargets()).toContain(mqttTopics.heartbeat('patji'));
  });

  describe('in production before a node says hello', () => {
    function deliverRetainedPinState(): void {
      brokerClient.deliver(mqttTopics.gpioState('patji', 20), {
        schema: MQTT_SCHEMAS.gpioState,
        node: 'patji',
        ts: NOW.toISOString(),
        pin: 20,
        level: 1,
        known: true,
      });
    }

    function sendPinCommandWithoutWaiting(): void {
      service.setPin('patji', { pin: 20, level: 0 }).catch(() => undefined);
    }

    function publishedCommandTopics(): string[] {
      return brokerClient.publishAsync.mock.calls
        .map(([topic]) => topic)
        .filter((topic) => topic !== mqttTopics.serverStatus);
    }

    beforeEach(async () => {
      startService('production');
      await connectToBroker();
      deliverRetainedPinState();
    });

    it('keeps heartbeating a node it knows only from its retained state, so a lost hello never fails it safe', async () => {
      for (let interval = 0; interval < 3; interval++) {
        expect(await heartbeatTargets()).toContain(
          mqttTopics.heartbeat('patji'),
        );
      }
    });

    it('sends it no command, and says why', async () => {
      await expect(
        service.setPin('patji', { pin: 20, level: 0 }),
      ).rejects.toMatchObject({
        code: ApiErrorCode.NodeAwaitingHello,
        message: expect.stringContaining('has not said hello as "production"'),
      });
      await expect(service.sendUpdate('patji', ORDER)).rejects.toMatchObject({
        code: ApiErrorCode.NodeAwaitingHello,
      });
      await expect(
        service.sendNodeConfig('patji', CONFIG_ORDER),
      ).rejects.toMatchObject({ code: ApiErrorCode.NodeAwaitingHello });
      expect(publishedCommandTopics()).toEqual([]);
    });

    it("commands it once it says hello, which with no environment is production's, as every agent before contract 1.4 sends", async () => {
      brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

      sendPinCommandWithoutWaiting();
      await service.sendUpdate('patji', ORDER);
      await service.sendNodeConfig('patji', CONFIG_ORDER);

      expect(publishedCommandTopics()).toEqual([
        mqttTopics.gpioSet('patji'),
        mqttTopics.update('patji'),
        mqttTopics.nodeConfig('patji'),
      ]);
    });

    it('commands it once its hello names production', async () => {
      brokerClient.deliver(
        mqttTopics.hello('patji'),
        buildHelloPayload({ environment: 'production' }),
      );

      sendPinCommandWithoutWaiting();

      expect(publishedCommandTopics()).toEqual([mqttTopics.gpioSet('patji')]);
    });

    it('still sends it no command after a hello the server rejects, and keeps heartbeating it', async () => {
      brokerClient.deliver(
        mqttTopics.hello('patji'),
        buildHelloPayload({ schema: 'not-a-hello' }),
      );

      await expect(
        service.setPin('patji', { pin: 20, level: 0 }),
      ).rejects.toMatchObject({ code: ApiErrorCode.NodeAwaitingHello });
      expect(await heartbeatTargets()).toContain(mqttTopics.heartbeat('patji'));
    });

    describe('when its hello is lost', () => {
      async function waitForHello(): Promise<void> {
        await vi.advanceTimersByTimeAsync(HELLO_WAIT_BEFORE_ASKING_AGAIN_MS);
      }

      async function waitOneHeartbeatShortOfHello(): Promise<void> {
        await vi.advanceTimersByTimeAsync(
          HELLO_WAIT_BEFORE_ASKING_AGAIN_MS - HEARTBEAT_INTERVAL_MS,
        );
      }

      async function waitOneMoreHeartbeat(): Promise<void> {
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
      }

      beforeEach(() => {
        brokerClient.publishedServerStates.length = 0;
      });

      it('announces the server online again once, to draw the hello it missed', async () => {
        await waitOneHeartbeatShortOfHello();
        expect(brokerClient.publishedServerStates).toEqual([]);

        await waitOneMoreHeartbeat();
        await waitForHello();

        expect(brokerClient.publishedServerStates).toEqual(['online']);
      });

      it('does not ask again for a node that has said hello', async () => {
        brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

        await waitForHello();

        expect(brokerClient.publishedServerStates).toEqual([]);
      });

      it('commands the node once the hello it drew arrives', async () => {
        await waitForHello();
        brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());

        sendPinCommandWithoutWaiting();

        expect(publishedCommandTopics()).toEqual([mqttTopics.gpioSet('patji')]);
      });

      it('asks again after the broker reconnects, which starts the wait over', async () => {
        await waitForHello();
        brokerClient.loseConnectionWithNothingPending();
        await connectToBroker();
        brokerClient.publishedServerStates.length = 0;

        await waitOneHeartbeatShortOfHello();
        expect(brokerClient.publishedServerStates).toEqual([]);

        await waitOneMoreHeartbeat();
        expect(brokerClient.publishedServerStates).toEqual(['online']);
      });
    });
  });
});
