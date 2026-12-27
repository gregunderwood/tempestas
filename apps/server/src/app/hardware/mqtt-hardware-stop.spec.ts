import {
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mqttTopics } from '@tempestas/domain';
import { generate, parser, type Packet } from 'mqtt-packet';
import { FixedClock } from '../common/clock';
import {
  HEARTBEAT_INTERVAL_MS,
  MqttHardwareService,
} from './mqtt-hardware.service';

const NOW = new Date('2026-12-27T12:00:00Z');
const STOPS_WITHIN_MS = 5_000;
const TEST_TIMEOUT_MS = 15_000;

/** Speaks real MQTT over TCP, so the library's own waits and disconnects are what is tested. */
class SmallBroker {
  readonly received: Packet[] = [];
  /** Keeps the connection open and says nothing, like a broker that has hung. */
  isSilent = false;
  private heldAnswers: (() => void)[] | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly server: Server = createServer((socket) =>
    this.serve(socket),
  );

  async listen(port = 0): Promise<number> {
    await new Promise<void>((resolve) =>
      this.server.listen(port, '127.0.0.1', resolve),
    );
    return (this.server.address() as AddressInfo).port;
  }

  async goAway(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  /** Everything but the connection itself waits for `releaseAnswers`, as on a slow network. */
  holdAnswers(): void {
    this.heldAnswers = [];
  }

  releaseAnswers(): void {
    const held = this.heldAnswers ?? [];
    this.heldAnswers = null;
    for (const answer of held) answer();
  }

  get publishedStates(): string[] {
    return this.received.flatMap((packet) =>
      packet.cmd === 'publish' && packet.topic === mqttTopics.serverStatus
        ? [JSON.parse(packet.payload.toString()).state]
        : [],
    );
  }

  get publishedTopics(): string[] {
    return this.received.flatMap((packet) =>
      packet.cmd === 'publish' ? [packet.topic] : [],
    );
  }

  hasReceived(command: Packet['cmd']): boolean {
    return this.received.some((packet) => packet.cmd === command);
  }

  get openConnectionCount(): number {
    return this.sockets.size;
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const packets = parser();
    packets.on('packet', (packet) => {
      this.received.push(packet);
      if (this.isSilent) return;
      if (this.heldAnswers && packet.cmd !== 'connect') {
        this.heldAnswers.push(() => this.answer(socket, packet));
        return;
      }
      this.answer(socket, packet);
    });
    socket.on('data', (bytes) => packets.parse(bytes));
  }

  private answer(socket: Socket, packet: Packet): void {
    if (packet.cmd === 'connect') {
      socket.write(
        generate({ cmd: 'connack', returnCode: 0, sessionPresent: false }),
      );
    }
    if (packet.cmd === 'subscribe') {
      socket.write(
        generate({
          cmd: 'suback',
          messageId: packet.messageId,
          granted: [1],
        }),
      );
    }
    if (packet.cmd === 'publish' && packet.qos === 1) {
      socket.write(generate({ cmd: 'puback', messageId: packet.messageId }));
    }
  }
}

describe('MqttHardwareService stopping', { timeout: TEST_TIMEOUT_MS }, () => {
  let broker: SmallBroker;
  let brokerPort: number;

  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    broker = new SmallBroker();
    brokerPort = await broker.listen();
  });

  afterEach(async () => {
    await broker.goAway();
    vi.restoreAllMocks();
  });

  async function startServer(role: string): Promise<MqttHardwareService> {
    const service = new MqttHardwareService(
      new ConfigService({
        CONTROLLER_ROLE: role,
        MQTT_URL: `mqtt://127.0.0.1:${brokerPort}`,
      }),
      new FixedClock(NOW),
    );
    await service.onApplicationBootstrap();
    return service;
  }

  async function startOnlineLeader(): Promise<MqttHardwareService> {
    const service = await startServer('leader');
    await vi.waitFor(() => expect(broker.publishedStates).toEqual(['online']));
    return service;
  }

  async function expectStopWithinDeadline(
    service: MqttHardwareService,
  ): Promise<void> {
    const outcome = await Promise.race([
      service.onModuleDestroy().then(() => 'stopped'),
      new Promise((resolve) =>
        setTimeout(() => resolve('still stopping'), STOPS_WITHIN_MS),
      ),
    ]);
    expect(outcome).toBe('stopped');
  }

  it('finishes when the broker is away', async () => {
    const service = await startOnlineLeader();
    await broker.goAway();

    await expectStopWithinDeadline(service);
  });

  it('finishes when the broker is connected but never answers, and drops the connection with no DISCONNECT, so the will still stands', async () => {
    const service = await startOnlineLeader();
    broker.isSilent = true;

    await expectStopWithinDeadline(service);

    await vi.waitFor(() => expect(broker.openConnectionCount).toBe(0));
    expect(broker.publishedStates).toEqual(['online', 'offline']);
    expect(broker.hasReceived('disconnect')).toBe(false);
  });

  it('still tells a broker that comes back during the stop, and says nothing after `offline`', async () => {
    const service = await startOnlineLeader();
    await broker.goAway();
    const stopped = expectStopWithinDeadline(service);

    broker = new SmallBroker();
    await broker.listen(brokerPort);
    await stopped;

    expect(broker.publishedStates).toEqual(['offline']);
    expect(broker.hasReceived('disconnect')).toBe(true);
  });

  it('does not start heartbeating again for a broker that comes back during the stop', async () => {
    const service = await startOnlineLeader();
    await broker.goAway();
    const startTimer = vi.spyOn(globalThis, 'setInterval');
    const stopped = expectStopWithinDeadline(service);

    broker = new SmallBroker();
    await broker.listen(brokerPort);
    await stopped;

    expect(broker.hasReceived('connect')).toBe(true);
    expect(startTimer).not.toHaveBeenCalledWith(
      expect.any(Function),
      HEARTBEAT_INTERVAL_MS,
    );
  });

  it('has its `offline` acknowledged before it disconnects when the broker answers', async () => {
    const service = await startOnlineLeader();

    await expectStopWithinDeadline(service);

    await vi.waitFor(() =>
      expect(broker.received.map((packet) => packet.cmd).slice(-2)).toEqual([
        'publish',
        'disconnect',
      ]),
    );
    expect(broker.publishedStates).toEqual(['online', 'offline']);
  });

  it('says nothing about the server when a follower stops', async () => {
    const service = await startServer('follower');
    await vi.waitFor(() =>
      expect(broker.publishedTopics).toEqual([mqttTopics.helloRequest]),
    );

    await expectStopWithinDeadline(service);

    await vi.waitFor(() => expect(broker.hasReceived('disconnect')).toBe(true));
    expect(broker.publishedStates).toEqual([]);
  });

  it('never says `online` after `offline` when it is stopped while still subscribing', async () => {
    broker.holdAnswers();
    const service = await startServer('leader');
    await vi.waitFor(() => expect(broker.hasReceived('subscribe')).toBe(true));
    const stopped = expectStopWithinDeadline(service);
    await vi.waitFor(() => expect(broker.publishedStates).toEqual(['offline']));

    broker.releaseAnswers();
    await stopped;

    await vi.waitFor(() => expect(broker.openConnectionCount).toBe(0));
    expect(broker.publishedStates).toEqual(['offline']);
  });

  it.each([
    ['answers', false],
    ['never answers', true],
  ])('switches no relay when the broker %s', async (_broker, isSilent) => {
    const service = await startOnlineLeader();
    broker.isSilent = isSilent;

    await expectStopWithinDeadline(service);

    expect(
      broker.publishedTopics.filter((topic) => topic.endsWith('/gpio/set')),
    ).toEqual([]);
  });
});
