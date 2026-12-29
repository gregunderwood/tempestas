import { ConfigService } from '@nestjs/config';
import {
  REALTIME_EVENTS,
  type Device,
  type Node,
  type Reading,
  type ReleaseStatus,
  type RulesCycle,
  type UnsentSystemStatus,
  type Zone,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { EnvironmentSetting } from '../common/environment-setting';
import { RealtimeGateway } from './realtime.gateway';

const PUBLISHED_AT = new Date('2026-01-10T12:00:01.000Z');

function reading(
  nodeId: string,
  temperature = 20,
  sensorId = 'scd4x-0',
): Reading {
  return {
    id: `r-${nodeId}-${sensorId}`,
    nodeId,
    sensorId,
    temperature,
    humidity: 55,
    co2: 600,
    createdAt: '2026-01-10T12:00:00.000Z',
  };
}

const STATUS: UnsentSystemStatus = {
  at: '2026-01-10T12:00:00.000Z',
  sensorStale: true,
  staleRoles: [],
  rolesWithNoSensor: [],
  quietSensors: [],
  staleControls: [],
  stuckOnControls: [],
  noProgressControls: [],
  nodesOnline: 1,
  nodesTotal: 2,
  nodesPending: 0,
  isLeading: true,
  lastEvaluationAt: '2026-01-10T12:00:00.000Z',
};

const RELEASE: ReleaseStatus = {
  runningVersion: '0.4.0',
  available: {
    version: '0.5.0',
    signedAt: '2026-01-10T11:00:00.000Z',
    notes: 'Heaters now say why they are on.',
    packages: [{ name: 'tempestas-server', version: '0.5.0' }],
    hubContractRange: null,
  },
  isNewerAvailable: true,
  sourceProblem: null,
  readAt: '2026-01-10T12:00:00.000Z',
  mirrorSync: null,
  lastUpgrade: null,
  isUpgradeRunning: false,
  pendingUpgrade: null,
  upgradeUnit: null,
  unitFirstUpgrade: null,
};

function createGateway(
  clock = new FixedClock(PUBLISHED_AT),
  environment = 'production',
  replay = '0',
): RealtimeGateway {
  return new RealtimeGateway(
    clock,
    new EnvironmentSetting(
      new ConfigService({
        TEMPESTAS_ENVIRONMENT: environment,
        TEMPESTAS_REPLAY: replay,
      }),
    ),
  );
}

function attach(gateway: RealtimeGateway) {
  const emit = vi.fn();
  // `server` is assigned by @WebSocketServer() at runtime.
  (gateway as unknown as { server: { emit: typeof emit } }).server = { emit };
  return emit;
}

function fakeClient() {
  return { emit: vi.fn() } as unknown as Parameters<
    RealtimeGateway['handleConnection']
  >[0];
}

function replayedEvents(client: ReturnType<typeof fakeClient>): unknown[][] {
  const calls = (client.emit as unknown as { mock: { calls: unknown[][] } })
    .mock.calls;
  return calls.filter((call) => call[0] !== REALTIME_EVENTS.environment);
}

describe('RealtimeGateway', () => {
  it('emits each event under its contract name', () => {
    const gateway = createGateway();
    const emit = attach(gateway);

    gateway.publishReading(reading('elantris'));
    gateway.publishDeviceState({ id: 'dev-1' } as Device);
    gateway.publishNodeState({ id: 'node-1' } as Node);
    gateway.publishZoneState({ id: 'zone-1' } as Zone);
    gateway.publishSystemStatus(STATUS);

    expect(emit.mock.calls.map((call) => call[0])).toEqual([
      REALTIME_EVENTS.readingLatest,
      REALTIME_EVENTS.deviceState,
      REALTIME_EVENTS.nodeState,
      REALTIME_EVENTS.zoneState,
      REALTIME_EVENTS.systemStatus,
    ]);
  });

  // The stale-sensor banner must not wait for the next tick to appear.
  it('replays the last reading per node and the last status to a new client', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.publishReading(reading('elantris', 20));
    gateway.publishReading(reading('elantris', 21));
    gateway.publishReading(reading('north-end'));
    gateway.publishSystemStatus(STATUS);

    const client = fakeClient();
    gateway.handleConnection(client);

    const events = replayedEvents(client);
    expect(events).toHaveLength(3); // two nodes, newest each, plus the status
    expect(events[0][1]).toMatchObject({ nodeId: 'elantris', temperature: 21 });
    expect(events[2][0]).toBe(REALTIME_EVENTS.systemStatus);
  });

  // Keyed by node alone, a new dashboard showed one pumphouse probe until the other spoke.
  it('replays the last reading of EVERY sensor on a node', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.publishReading(reading('pumphouse', 7, 'air'));
    gateway.publishReading(reading('pumphouse', 1.5, 'pipes'));

    const client = fakeClient();
    gateway.handleConnection(client);

    const events = replayedEvents(client);
    expect(events.map((event) => (event[1] as Reading).sensorId)).toEqual([
      'air',
      'pipes',
    ]);
  });

  it('does not replay device, node or zone state', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.publishDeviceState({ id: 'dev-1' } as Device);
    gateway.publishNodeState({ id: 'node-1' } as Node);
    gateway.publishZoneState({ id: 'zone-1' } as Zone);

    const client = fakeClient();
    gateway.handleConnection(client);
    expect(replayedEvents(client)).toEqual([]);
  });

  // A virtual environment's every page names it, from the first paint after the socket connects.
  it.each(['staging', 'production'])(
    'tells every connecting browser which environment it is talking to (%s)',
    (environment) => {
      const gateway = createGateway(new FixedClock(PUBLISHED_AT), environment);
      const client = fakeClient();

      gateway.handleConnection(client);

      expect(client.emit).toHaveBeenCalledWith(REALTIME_EVENTS.environment, {
        environment,
        isReplay: false,
      });
    },
  );

  it('tells every connecting browser that a replay reports recorded readings', () => {
    const gateway = createGateway(new FixedClock(PUBLISHED_AT), 'sandbox', '1');
    const client = fakeClient();

    gateway.handleConnection(client);

    expect(client.emit).toHaveBeenCalledWith(REALTIME_EVENTS.environment, {
      environment: 'sandbox',
      isReplay: true,
    });
  });

  it('stamps a published status with the server clock as it is sent', () => {
    const gateway = createGateway();
    const emit = attach(gateway);

    gateway.publishSystemStatus(STATUS);

    expect(emit).toHaveBeenCalledWith(REALTIME_EVENTS.systemStatus, {
      ...STATUS,
      release: null,
      sentAt: PUBLISHED_AT.toISOString(),
    });
  });

  it('pushes a new release status at once, with the last status from the rules', () => {
    const gateway = createGateway();
    const emit = attach(gateway);
    gateway.publishSystemStatus(STATUS);

    gateway.publishReleaseStatus(RELEASE);

    expect(emit).toHaveBeenLastCalledWith(REALTIME_EVENTS.systemStatus, {
      ...STATUS,
      release: RELEASE,
      sentAt: PUBLISHED_AT.toISOString(),
    });
  });

  it('keeps the release status for the next status and for a new client', () => {
    const gateway = createGateway();
    const emit = attach(gateway);
    gateway.publishReleaseStatus(RELEASE);
    expect(emit).not.toHaveBeenCalled();

    gateway.publishSystemStatus(STATUS);
    const client = fakeClient();
    gateway.handleConnection(client);

    expect(emit).toHaveBeenCalledWith(
      REALTIME_EVENTS.systemStatus,
      expect.objectContaining({ release: RELEASE }),
    );
    expect(client.emit).toHaveBeenCalledWith(
      REALTIME_EVENTS.systemStatus,
      expect.objectContaining({ release: RELEASE }),
    );
  });

  // A replay stamped with its publish time would make a stalled server look like a browser clock running ahead.
  it('stamps a replayed status with the time of the replay, not of the publish', () => {
    const clock = new FixedClock(PUBLISHED_AT);
    const gateway = createGateway(clock);
    attach(gateway);
    gateway.publishSystemStatus(STATUS);
    clock.advanceSeconds(300);

    const client = fakeClient();
    gateway.handleConnection(client);

    expect(client.emit).toHaveBeenCalledWith(REALTIME_EVENTS.systemStatus, {
      ...STATUS,
      release: null,
      sentAt: '2026-01-10T12:05:01.000Z',
    });
  });

  // Every publisher is mid-way through something that matters more than the dashboard.
  it('never throws when there is no server attached yet', () => {
    const gateway = createGateway();
    expect(() => gateway.publishReading(reading('elantris'))).not.toThrow();
  });

  it('never throws when emitting fails', () => {
    const gateway = createGateway();
    (gateway as unknown as { server: { emit: () => never } }).server = {
      emit: () => {
        throw new Error('socket gone');
      },
    };
    expect(() => gateway.publishSystemStatus(STATUS)).not.toThrow();
  });

  it('tracks connected clients', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.handleConnection(fakeClient());
    gateway.handleConnection(fakeClient());
    expect(gateway.countConnectedClients()).toBe(2);
    gateway.handleDisconnect();
    expect(gateway.countConnectedClients()).toBe(1);
  });
});

describe('RealtimeGateway rules cycles', () => {
  const cycleAt = (at: string): RulesCycle => ({
    at,
    evaluations: [],
    failingZones: [],
  });

  function rulesCyclesReplayedTo(
    client: ReturnType<typeof fakeClient>,
  ): unknown[][] {
    return (client.emit as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([event]) => event === REALTIME_EVENTS.rulesCycle,
    );
  }

  it('emits a cycle under rules:cycle', () => {
    const gateway = createGateway();
    const emit = attach(gateway);
    gateway.publishRulesCycle(cycleAt('2026-01-10T12:00:00.000Z'));
    expect(emit).toHaveBeenCalledWith(
      REALTIME_EVENTS.rulesCycle,
      cycleAt('2026-01-10T12:00:00.000Z'),
    );
  });

  it('replays only the newest cycle to a client that connects', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.publishRulesCycle(cycleAt('2026-01-10T12:00:00.000Z'));
    gateway.publishRulesCycle(cycleAt('2026-01-10T12:00:10.000Z'));

    const client = fakeClient();
    gateway.handleConnection(client);
    expect(rulesCyclesReplayedTo(client)).toEqual([
      [REALTIME_EVENTS.rulesCycle, cycleAt('2026-01-10T12:00:10.000Z')],
    ]);
  });

  it('replays nothing once the cycle has been forgotten', () => {
    const gateway = createGateway();
    attach(gateway);
    gateway.publishRulesCycle(cycleAt('2026-01-10T12:00:00.000Z'));
    gateway.forgetRulesCycle();

    const client = fakeClient();
    gateway.handleConnection(client);
    expect(rulesCyclesReplayedTo(client)).toEqual([]);
  });
});
