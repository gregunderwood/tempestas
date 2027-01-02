import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect } from 'mqtt';
import { FixedClock, SystemClock, type Clock } from '../common/clock';
import type { ControllerNames } from '../common/controller-names';
import type { Repository } from 'typeorm';
import {
  AgentApp,
  ApiErrorCode,
  DeviceRole,
  mqttTopics,
  NodeKind,
  NodeStatus,
  type BoardSettings,
  type NodeCapabilities,
} from '@tempestas/domain';
import type { HardwareService, NodeHello } from '../hardware/hardware.service';
import {
  HEARTBEAT_INTERVAL_MS,
  MqttHardwareService,
} from '../hardware/mqtt-hardware.service';
import {
  buildHelloPayload,
  FakeBrokerClient,
} from '../hardware/fake-broker-client.fixtures';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import type { DeviceEntity } from '../devices/models';
import type { SensorReadingEntity } from '../readings/models';
import type { ZoneEntity } from '../zones/models';
import { NodesService, ONLINE_SWEEP_INTERVAL_MS } from './nodes.service';
import type { NodeRebootsService } from './node-reboots.service';
import { buildBoardReport } from './board-report.fixtures';
import type { ZoneDepartureGuard } from './zone-departure-guard';
import { NODE_OFFLINE_AFTER_MS } from './node-registry';
import type { NodeEntity } from './models';
import type { NodeUpdatesService } from './node-updates.service';
import type { NodeConfigurationsService } from './node-configurations.service';
import type { JoinedMachines } from '../machines/joined-machines';
import type { DevicesService } from '../devices/devices.service';
import { EMPTY, Subject } from 'rxjs';
import { AgentPackagesService } from '../agent-releases/agent-packages.service';
import { AgentReleasesService } from '../agent-releases/agent-releases.service';
import { AgentUpdateSourcesService } from '../agent-releases/agent-update-sources.service';
import {
  makeAgentReleasesRoot,
  writeBundle,
} from '../agent-releases/agent-release-bundles.fixtures';

vi.mock('mqtt', () => ({ connect: vi.fn() }));

const NO_AGENT_RELEASES_DIRECTORY = '/nonexistent/agent-releases';

const nodeUpdatesWithNoHistory = {
  changes$: EMPTY,
  summarize: async () => new Map(),
} as unknown as NodeUpdatesService;

const nodeConfigurationsWithNoHistory = {
  changes$: EMPTY,
  summarize: async () => new Map(),
} as unknown as NodeConfigurationsService;

const nodeRebootsWithNoHistory = {
  changes$: EMPTY,
  summarize: async () => new Map(),
} as unknown as NodeRebootsService;

const departuresAlwaysAllowed = {
  assertAcknowledged: async () => undefined,
} as unknown as ZoneDepartureGuard;

const noMachineHasJoined = {
  isJoining: async () => false,
  finishJoining: vi.fn(),
} as unknown as JoinedMachines;

const onlyElantrisIsAController = {
  has: (nodeId: string) => nodeId === 'elantris',
} as unknown as ControllerNames;

const devicesWithNoChanges = {
  nodeChanges$: EMPTY,
} as unknown as DevicesService;

const AT = new Date('2026-01-10T12:00:00Z');

const CAPABILITIES: NodeCapabilities = {
  contractVersion: 1,
  gpio: { pins: [16], supportsReadback: true },
  sensors: [
    {
      sensorId: 'scd4x-0',
      kind: 'scd4x',
      metrics: ['co2'],
      sampleIntervalMs: 10_000,
    },
  ],
  hasRtc: true,
};

function hello(overrides: Partial<NodeHello> = {}): NodeHello {
  return {
    nodeId: 'elantris',
    kind: NodeKind.RaspberryPi,
    agentName: 'agent-linux',
    agentVersion: '1.0.0',
    capabilities: CAPABILITIES,
    bootId: 'boot-1',
    configRevision: null,
    configId: null,
    takesConfig: false,
    updatesThrough: null,
    deadManS: null,
    board: null,
    receivedAt: AT,
    ...overrides,
  };
}

function node(overrides: Partial<NodeEntity> = {}): NodeEntity {
  return {
    id: 'node-uuid',
    slug: 'elantris',
    displayName: 'Elantris',
    location: null,
    kind: NodeKind.RaspberryPi,
    status: NodeStatus.Admitted,
    capabilities: CAPABILITIES,
    agentVersion: '1.0.0',
    bootId: 'boot-1',
    online: false,
    lastSeenAt: null,
    zoneId: 'zone-uuid',
    ...overrides,
  } as NodeEntity;
}

interface LatestReadingRow {
  nodeId: string;
  latest: Date;
}

interface ServiceCollaborators {
  clock?: Clock;
  agentReleases?: AgentReleasesService;
  hardware?: HardwareService;
  isLeader?: boolean;
  zoneDepartures?: ZoneDepartureGuard;
  nodeConfigurations?: NodeConfigurationsService;
  devices?: DevicesService;
  joinedMachines?: JoinedMachines;
  deviceRows?: DeviceEntity[];
}

function makeService(
  initial: NodeEntity[] = [],
  zones: ZoneEntity[] = [],
  {
    clock = new SystemClock(),
    agentReleases = new AgentReleasesService(NO_AGENT_RELEASES_DIRECTORY),
    hardware,
    isLeader = true,
    zoneDepartures = departuresAlwaysAllowed,
    nodeConfigurations = nodeConfigurationsWithNoHistory,
    devices = devicesWithNoChanges,
    joinedMachines = noMachineHasJoined,
    deviceRows = [],
  }: ServiceCollaborators = {},
) {
  const rows = [...initial];
  const latestReadingRows: LatestReadingRow[] = [];
  let nextId = 1;

  const nodeRepository = {
    findOne: vi.fn(
      async ({ where }: { where: { slug?: string; id?: string } }) => {
        return (
          rows.find(
            (row) =>
              (where.slug !== undefined && row.slug === where.slug) ||
              (where.id !== undefined && row.id === where.id),
          ) ?? null
        );
      },
    ),
    find: vi.fn(async () => rows),
    create: vi.fn(
      (fields: Partial<NodeEntity>) => ({ ...fields }) as NodeEntity,
    ),
    save: vi.fn(async (row: NodeEntity) => {
      if (!row.id) row.id = `generated-${nextId++}`;
      if (!rows.includes(row)) rows.push(row);
      return row;
    }),
    remove: vi.fn(async (row: NodeEntity) => {
      rows.splice(rows.indexOf(row), 1);
      return row;
    }),
  } as unknown as Repository<NodeEntity>;

  const aggregate = {
    select: () => aggregate,
    addSelect: () => aggregate,
    where: () => aggregate,
    groupBy: () => aggregate,
    getRawMany: async () => [],
  };
  const deviceRepository = {
    createQueryBuilder: () => aggregate,
    find: async () => deviceRows,
  } as unknown as Repository<DeviceEntity>;
  const latestReadingAggregate = {
    ...aggregate,
    select: () => latestReadingAggregate,
    addSelect: () => latestReadingAggregate,
    where: () => latestReadingAggregate,
    groupBy: () => latestReadingAggregate,
    getRawMany: async () => latestReadingRows,
  };
  const readingRepository = {
    createQueryBuilder: () => latestReadingAggregate,
  } as unknown as Repository<SensorReadingEntity>;
  const zoneRepository = {
    findOne: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        zones.find((zone) => zone.id === where.id) ?? null,
    ),
  } as unknown as Repository<ZoneEntity>;
  const recordAcceptedHello = vi.fn();
  const hardwareDouble = {
    recordAcceptedHello,
    isLeader,
  } as unknown as HardwareService;
  const publishNodeState = vi.fn();
  const realtime = { publishNodeState } as unknown as RealtimeGateway;

  const service = new NodesService(
    nodeRepository,
    deviceRepository,
    readingRepository,
    zoneRepository,
    hardware ?? hardwareDouble,
    realtime,
    clock,
    new AgentUpdateSourcesService(
      agentReleases,
      new AgentPackagesService(new ConfigService({})),
      new ConfigService({}),
    ),
    nodeUpdatesWithNoHistory,
    nodeConfigurations,
    nodeRebootsWithNoHistory,
    devices,
    zoneDepartures,
    joinedMachines,
    onlyElantrisIsAController,
  );
  return {
    service,
    rows,
    nodeRepository,
    publishNodeState,
    latestReadingRows,
    recordAcceptedHello,
  };
}

describe('NodesService list', () => {
  it('says which entries are controllers', async () => {
    const { service } = makeService([
      node(),
      node({ id: 'bench-uuid', slug: 'bench-pi' }),
    ]);
    const listed = await service.findAll();
    expect(
      listed.map(({ slug, isController }) => [slug, isController]),
    ).toEqual([
      ['elantris', true],
      ['bench-pi', false],
    ]);
  });
});

describe('NodesService hello ingest', () => {
  it('registers an unknown node as pending', async () => {
    const { service, rows } = makeService();
    await service.handleHello(hello({ nodeId: 'ghost' }));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      slug: 'ghost',
      status: NodeStatus.Pending,
      online: true,
      lastSeenAt: AT,
    });
  });

  describe('a machine whose login Add hardware made', () => {
    const LOGIN_MADE_AT = new Date(AT.getTime() - 1000);

    function joinedMachine(name: string) {
      const finishJoining = vi.fn(async () => undefined);
      return {
        finishJoining,
        joinedMachines: {
          isJoining: async (nodeName: string, helloAt: Date) =>
            nodeName === name && helloAt > LOGIN_MADE_AT,
          finishJoining,
        } as unknown as JoinedMachines,
      };
    }

    it('is admitted at its first hello with no zone, and creates no device', async () => {
      const { joinedMachines, finishJoining } = joinedMachine('bench-machine');
      const { service, rows, publishNodeState } = makeService([], [], {
        joinedMachines,
      });

      await service.handleHello(hello({ nodeId: 'bench-machine' }));

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        slug: 'bench-machine',
        status: NodeStatus.Admitted,
      });
      expect(rows[0].zoneId ?? null).toBeNull();
      expect(publishNodeState).toHaveBeenCalledTimes(1);
      expect(finishJoining).toHaveBeenCalledWith('bench-machine');
    });

    it('does not let another unknown node in with it', async () => {
      const { joinedMachines, finishJoining } = joinedMachine('bench-machine');
      const { service, rows } = makeService([], [], { joinedMachines });

      await service.handleHello(hello({ nodeId: 'ghost' }));

      expect(rows[0].status).toBe(NodeStatus.Pending);
      expect(finishJoining).not.toHaveBeenCalled();
    });

    it('takes the place of a node, which keeps what a person set and is sent nothing', async () => {
      const { joinedMachines, finishJoining } = joinedMachine('elantris');
      const replaced = node({
        zoneId: 'zone-greenhouse',
        displayName: 'Greenhouse controller',
        deadManS: 600,
      });
      const { service, rows } = makeService([replaced], [], { joinedMachines });

      await service.handleHello(hello({ bootId: 'a-new-card' }));

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: replaced.id,
        status: NodeStatus.Admitted,
        zoneId: 'zone-greenhouse',
        displayName: 'Greenhouse controller',
        deadManS: 600,
        bootId: 'a-new-card',
      });
      expect(finishJoining).toHaveBeenCalledWith('elantris');
    });

    it('is not finished by a hello the replaced machine sent before', async () => {
      const { joinedMachines, finishJoining } = joinedMachine('elantris');
      const { service, rows } = makeService(
        [node({ status: NodeStatus.Pending })],
        [],
        { joinedMachines },
      );

      await service.handleHello(hello({ receivedAt: LOGIN_MADE_AT }));

      expect(finishJoining).not.toHaveBeenCalled();
      expect(rows[0].status).toBe(NodeStatus.Pending);
    });

    it('admits a node that was still pending', async () => {
      const { joinedMachines } = joinedMachine('elantris');
      const { service, rows } = makeService(
        [node({ status: NodeStatus.Pending })],
        [],
        { joinedMachines },
      );
      await service.handleHello(hello());
      expect(rows[0].status).toBe(NodeStatus.Admitted);
    });

    it('never re-admits a node an operator disabled', async () => {
      const { joinedMachines } = joinedMachine('elantris');
      const { service, rows } = makeService(
        [node({ status: NodeStatus.Disabled })],
        [],
        { joinedMachines },
      );

      await service.handleHello(hello());

      expect(rows[0].status).toBe(NodeStatus.Disabled);
    });
  });

  it('never changes the status of a node that already exists', async () => {
    for (const status of [
      NodeStatus.Pending,
      NodeStatus.Admitted,
      NodeStatus.Disabled,
    ]) {
      const { service, rows } = makeService([node({ status })]);
      await service.handleHello(hello());
      expect(rows[0].status).toBe(status);
    }
  });

  it('refreshes the node-owned facts on a re-announce', async () => {
    const { service, rows } = makeService([
      node({ agentVersion: '0.9.0', online: false }),
    ]);
    await service.handleHello(
      hello({ agentVersion: '1.0.0', bootId: 'boot-2' }),
    );

    expect(rows[0]).toMatchObject({
      agentVersion: '1.0.0',
      bootId: 'boot-2',
      online: true,
      lastSeenAt: AT,
    });
  });

  // A node on its fallback says hello with no revision; the alarm after it is what keeps the problem.
  it('keeps a settings problem through a hello from a node still on its fallback', async () => {
    const { service, rows } = makeService([
      node({ settingsProblem: "could not claim the saved settings' lines" }),
    ]);
    await service.handleHello(
      hello({ configRevision: null, takesConfig: true }),
    );

    expect(rows[0].settingsProblem).toBe(
      "could not claim the saved settings' lines",
    );
  });

  it('clears a settings problem when the agent restarts, since a restart still broken raises it again', async () => {
    const { service, rows } = makeService([
      node({ settingsProblem: "could not claim the saved settings' lines" }),
    ]);
    await service.handleHello(
      hello({ configRevision: null, takesConfig: false, bootId: 'boot-2' }),
    );

    expect(rows[0].settingsProblem).toBeNull();
  });

  it('stores the revision a node runs and whether it takes settings, and clears its settings problem', async () => {
    const { service, rows } = makeService([
      node({ settingsProblem: "could not claim the saved settings' lines" }),
    ]);
    await service.handleHello(
      hello({ configRevision: 3, configId: 'config-3', takesConfig: true }),
    );

    expect(rows[0]).toMatchObject({
      configRevision: 3,
      configId: 'config-3',
      takesConfig: true,
      settingsProblem: null,
    });
  });

  it("records a node's settings problem", async () => {
    const { service, rows } = makeService([node()]);
    await service.recordSettingsProblem({
      nodeId: 'elantris',
      message: "could not start the saved settings' sensor",
    });

    expect(rows[0].settingsProblem).toBe(
      "could not start the saved settings' sensor",
    );
  });

  it('tells the hardware a hello was accepted only once it is stored', async () => {
    const { service, nodeRepository, recordAcceptedHello } = makeService([
      node(),
    ]);
    const announced = hello({ agentVersion: '1.2.0' });
    recordAcceptedHello.mockImplementation(() =>
      expect(nodeRepository.save).toHaveBeenCalled(),
    );

    await service.handleHello(announced);

    expect(recordAcceptedHello).toHaveBeenCalledWith(announced);
  });

  it('tells the hardware a new node said hello once it is stored', async () => {
    const { service, rows, recordAcceptedHello, publishNodeState } =
      makeService();
    const announced = hello({ nodeId: 'ghost' });
    recordAcceptedHello.mockImplementation(() => {
      expect(rows).toHaveLength(1);
      expect(publishNodeState).not.toHaveBeenCalled();
    });

    await service.handleHello(announced);

    expect(recordAcceptedHello).toHaveBeenCalledWith(announced);
  });

  it('does not call a hello accepted when storing it fails', async () => {
    const { service, nodeRepository, recordAcceptedHello } = makeService([
      node(),
    ]);
    vi.mocked(nodeRepository.save).mockRejectedValueOnce(
      new Error('database is down'),
    );

    await expect(service.handleHello(hello())).rejects.toThrow(
      'database is down',
    );

    expect(recordAcceptedHello).not.toHaveBeenCalled();
  });

  it('leaves the operator-owned fields alone', async () => {
    const { service, rows } = makeService([
      node({ displayName: 'The Brain', location: 'north end' }),
    ]);
    await service.handleHello(hello());
    expect(rows[0]).toMatchObject({
      displayName: 'The Brain',
      location: 'north end',
    });
  });
});

describe('NodesService with the MQTT driver', () => {
  let brokerClient: FakeBrokerClient;
  let hardware: MqttHardwareService;

  async function connectAsLeader(): Promise<void> {
    brokerClient = new FakeBrokerClient();
    vi.mocked(connect).mockReturnValue(
      brokerClient as unknown as ReturnType<typeof connect>,
    );
    hardware = new MqttHardwareService(
      new ConfigService({ CONTROLLER_ROLE: 'leader' }),
      new FixedClock(AT),
    );
    hardware.onApplicationBootstrap();
    brokerClient.connectToBroker();
    await vi.advanceTimersByTimeAsync(0);
    brokerClient.acknowledgeSubscribe();
    await vi.advanceTimersByTimeAsync(0);
  }

  async function readNextHeartbeat(): Promise<Record<string, unknown>> {
    brokerClient.publish.mockClear();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    const [heartbeat] = brokerClient.publish.mock.calls
      .filter(([topic]) => topic === mqttTopics.heartbeat('patji'))
      .map(([, body]) => JSON.parse(body as string));
    return heartbeat;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    await connectAsLeader();
  });

  afterEach(async () => {
    await hardware.onModuleDestroy();
    vi.useRealTimers();
  });

  it('names the version in the heartbeat once the registry has stored the hello', async () => {
    const { service, rows } = makeService([], [], { hardware });
    service.onModuleInit();

    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    const heartbeat = await readNextHeartbeat();

    expect(rows).toHaveLength(1);
    expect(heartbeat.agentVersion).toBe('1.2.0');
    service.onModuleDestroy();
  });

  it('names no version when the registry fails to store the hello', async () => {
    const { service, nodeRepository } = makeService([], [], { hardware });
    vi.mocked(nodeRepository.save).mockRejectedValue(
      new Error('database is down'),
    );
    service.onModuleInit();

    brokerClient.deliver(mqttTopics.hello('patji'), buildHelloPayload());
    const heartbeat = await readNextHeartbeat();

    expect(heartbeat.agentVersion).toBeNull();
    service.onModuleDestroy();
  });
});

describe('NodesService.findAll', () => {
  it('tells each node the newer release it could be updated to', async () => {
    const root = makeAgentReleasesRoot();
    writeBundle(root, AgentApp.Linux, '1.1.4');
    const agentReleases = new AgentReleasesService(root);
    await agentReleases.onModuleInit();
    const { service } = makeService(
      [
        node({
          agentName: AgentApp.Linux,
          agentVersion: '1.1.3',
          capabilities: { ...CAPABILITIES, contractMinor: 1 },
        }),
      ],
      [],
      { agentReleases },
    );

    const [listed] = await service.findAll();

    expect(listed.availableUpdate).toBe('1.1.4');
  });
});

describe('NodesService availability', () => {
  it('marks a node online and records the sighting', async () => {
    const { service, rows } = makeService([node({ online: false })]);
    await service.handleAvailability({
      nodeId: 'elantris',
      online: true,
      at: AT,
    });
    expect(rows[0]).toMatchObject({ online: true, lastSeenAt: AT });
  });

  it('does not treat an LWT as a sighting', async () => {
    const seen = new Date('2026-01-10T11:00:00Z');
    const { service, rows } = makeService([
      node({ online: true, lastSeenAt: seen }),
    ]);
    await service.handleAvailability({
      nodeId: 'elantris',
      online: false,
      at: AT,
    });
    expect(rows[0]).toMatchObject({ online: false, lastSeenAt: seen });
  });

  it('ignores a status for a node that has never said hello', async () => {
    const { service, rows } = makeService();
    await service.handleAvailability({ nodeId: 'ghost', online: true, at: AT });
    expect(rows).toHaveLength(0);
  });
});

describe('NodesService.resolveForSample', () => {
  it('accepts an admitted node and hands back its uuid for the FK', async () => {
    const { service } = makeService([node()]);
    await expect(service.resolveForSample('elantris')).resolves.toMatchObject({
      accepted: true,
      node: { id: 'node-uuid' },
    });
  });

  it('rejects pending, disabled and unknown, and says which', async () => {
    const { service } = makeService([
      node({ status: NodeStatus.Pending }),
      node({ id: 'other-uuid', slug: 'rejected', status: NodeStatus.Disabled }),
    ]);

    await expect(service.resolveForSample('elantris')).resolves.toEqual({
      accepted: false,
      reason: 'pending',
    });
    await expect(service.resolveForSample('rejected')).resolves.toEqual({
      accepted: false,
      reason: 'disabled',
    });
    await expect(service.resolveForSample('nobody')).resolves.toEqual({
      accepted: false,
      reason: 'unknown-node',
    });
  });
});

describe('NodesService sensor settings', () => {
  it('stores settings the agent would take', async () => {
    const { service, rows } = makeService([node()]);
    const sensorSettings = { kind: 'scd4x' as const, sampleIntervalS: 10 };

    await service.update('node-uuid', { sensorSettings });

    expect(rows[0].sensorSettings).toEqual(sensorSettings);
  });

  it('refuses settings the agent would refuse, before they are saved', async () => {
    const { service, rows } = makeService([node()]);

    await expect(
      service.update('node-uuid', {
        sensorSettings: { kind: 'scd4x', sampleIntervalS: 60 },
      }),
    ).rejects.toMatchObject({
      response: {
        code: ApiErrorCode.ValidationFailed,
        message: expect.stringMatching(/sampleIntervalS/),
      },
    });
    expect(rows[0].sensorSettings).toBeUndefined();
  });

  it('clears them to no sensor', async () => {
    const { service, rows } = makeService([
      node({ sensorSettings: { kind: 'scd4x' } }),
    ]);

    await service.update('node-uuid', { sensorSettings: null });

    expect(rows[0].sensorSettings).toBeNull();
  });
});

describe('NodesService dead-man', () => {
  const ON_DEAD_MAN_CONTRACT = { ...CAPABILITIES, contractMinor: 7 };

  function configurable(overrides: Partial<NodeEntity> = {}): NodeEntity {
    return node({
      takesConfig: true,
      capabilities: ON_DEAD_MAN_CONTRACT,
      deadManS: null,
      ...overrides,
    });
  }

  it.each([30, 600, 900])('stores %s s', async (deadManS) => {
    const { service, rows } = makeService([configurable()]);

    await service.update('node-uuid', { deadManS });

    expect(rows[0].deadManS).toBe(deadManS);
  });

  it.each([10, 86_400, 60.5, '600'])(
    'refuses %j before it is saved, naming the bounds',
    async (deadManS) => {
      const { service, rows } = makeService([configurable()]);

      await expect(
        service.update('node-uuid', { deadManS: deadManS as number }),
      ).rejects.toMatchObject({
        response: {
          code: ApiErrorCode.ValidationFailed,
          message: expect.stringMatching(/from 30 to 900/),
        },
      });
      expect(rows[0].deadManS).toBeNull();
    },
  );

  it.each([
    ['takes no settings from the leader', { takesConfig: false }],
    [
      'predates the dead-man',
      { capabilities: { ...CAPABILITIES, contractMinor: 6 } },
    ],
  ])('refuses one for a node that %s', async (_reason, overrides) => {
    const { service, rows } = makeService([configurable(overrides)]);

    await expect(
      service.update('node-uuid', { deadManS: 600 }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: ApiErrorCode.ConfigurationNotSendable },
    });
    expect(rows[0].deadManS).toBeNull();
  });

  it('refuses to change one on a follower', async () => {
    const { service, rows } = makeService([configurable()], [], {
      isLeader: false,
    });

    await expect(
      service.update('node-uuid', { deadManS: 600 }),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.ControllerIsFollower },
    });
    expect(rows[0].deadManS).toBeNull();
  });

  it('clears one saved before the node was rolled back', async () => {
    const { service, rows } = makeService([
      configurable({
        capabilities: { ...CAPABILITIES, contractMinor: 6 },
        deadManS: 600,
      }),
    ]);

    await service.update('node-uuid', { deadManS: null });

    expect(rows[0].deadManS).toBeNull();
  });

  it('stores the one a node reports it runs, apart from the one chosen', async () => {
    const { service, rows } = makeService([configurable({ deadManS: 600 })]);

    await service.handleHello(hello({ deadManS: 30 }));

    expect(rows[0]).toMatchObject({ deadManS: 600, runningDeadManS: 30 });
  });

  it('forgets the reported one once the node is rolled back to an agent that says none', async () => {
    const { service, rows } = makeService([
      configurable({ runningDeadManS: 600 }),
    ]);

    await service.handleHello(hello({ deadManS: null }));

    expect(rows[0].runningDeadManS).toBeNull();
  });
});

describe('NodesService admission lifecycle', () => {
  it('admits a pending node', async () => {
    const { service, rows } = makeService([
      node({ status: NodeStatus.Pending }),
    ]);
    const admitted = await service.admit('node-uuid', {});
    expect(rows[0].status).toBe(NodeStatus.Admitted);
    expect(admitted.status).toBe(NodeStatus.Admitted);
  });

  it('is idempotent, so a double-clicked admit button is not an error', async () => {
    const { service } = makeService([node({ status: NodeStatus.Pending })]);
    await service.admit('node-uuid', {});
    await expect(service.admit('node-uuid', {})).resolves.toMatchObject({
      status: NodeStatus.Admitted,
    });
  });

  it('assigns the zone as part of admitting', async () => {
    const zone = { id: 'zone-2' } as ZoneEntity;
    const { service, rows } = makeService(
      [node({ status: NodeStatus.Pending })],
      [zone],
    );
    await service.admit('node-uuid', {
      zoneId: 'zone-2',
      displayName: 'North End',
    });
    expect(rows[0]).toMatchObject({
      zoneId: 'zone-2',
      displayName: 'North End',
    });
  });

  it('rejects an admit naming a zone that does not exist', async () => {
    const { service, rows } = makeService([
      node({ status: NodeStatus.Pending }),
    ]);
    await expect(
      service.admit('node-uuid', { zoneId: 'no-such-zone' }),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(rows[0].status).toBe(NodeStatus.Pending);
  });

  it('disables a node without deleting its history', async () => {
    const { service, rows } = makeService([node()]);
    await service.disable('node-uuid');
    expect(rows[0].status).toBe(NodeStatus.Disabled);
    expect(rows).toHaveLength(1);
  });

  it('deletes a pending node, so a typo can be cleaned up', async () => {
    const { service, rows } = makeService([
      node({ status: NodeStatus.Pending }),
    ]);
    await service.remove('node-uuid');
    expect(rows).toHaveLength(0);
  });

  it('refuses to delete an admitted node', async () => {
    const { service, rows } = makeService([node()]);
    await expect(service.remove('node-uuid')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(rows).toHaveLength(1);
  });
});

describe('NodesService zone changes on a follower', () => {
  const otherZone = { id: 'zone-2' } as ZoneEntity;

  it('refuses to move a node to another zone, which is policy', async () => {
    const { service, rows } = makeService([node()], [otherZone], {
      isLeader: false,
    });

    await expect(
      service.update('node-uuid', { zoneId: 'zone-2' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: ApiErrorCode.ControllerIsFollower },
    });
    expect(rows[0].zoneId).toBe('zone-uuid');
  });

  it('refuses to admit a node into a zone', async () => {
    const { service, rows } = makeService(
      [node({ status: NodeStatus.Pending, zoneId: null })],
      [otherZone],
      { isLeader: false },
    );

    await expect(
      service.admit('node-uuid', { zoneId: 'zone-2' }),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.ControllerIsFollower },
    });
    expect(rows[0]).toMatchObject({ status: NodeStatus.Pending, zoneId: null });
  });

  it('still saves the fields a follower may set, with the zone unchanged', async () => {
    const { service, rows } = makeService([node()], [otherZone], {
      isLeader: false,
    });

    await service.update('node-uuid', {
      zoneId: 'zone-uuid',
      displayName: 'Bench',
      location: 'Shed',
    });

    expect(rows[0]).toMatchObject({
      zoneId: 'zone-uuid',
      displayName: 'Bench',
      location: 'Shed',
    });
  });
});

describe('NodesService zone changes that leave roles with no sensor', () => {
  const otherZone = { id: 'zone-2' } as ZoneEntity;
  const acknowledgement = {
    zoneId: 'zone-uuid',
    roles: [DeviceRole.Heater],
  };

  function refusingDepartures() {
    const assertAcknowledged = vi.fn(async () => {
      throw new ConflictException({
        code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
      });
    });
    return {
      assertAcknowledged,
      guard: { assertAcknowledged } as unknown as ZoneDepartureGuard,
    };
  }

  it('asks the guard with the acknowledgement sent, and keeps the zone when it refuses', async () => {
    const { assertAcknowledged, guard } = refusingDepartures();
    const { service, rows } = makeService([node()], [otherZone], {
      zoneDepartures: guard,
    });

    await expect(
      service.update('node-uuid', {
        zoneId: 'zone-2',
        acknowledgedRolesLeftWithNoSensor: acknowledgement,
      }),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor },
    });
    expect(assertAcknowledged).toHaveBeenCalledWith(
      expect.objectContaining({ zoneId: 'zone-uuid' }),
      acknowledgement,
    );
    expect(rows[0].zoneId).toBe('zone-uuid');
  });

  it('refuses a follower first, before looking at what the move leaves', async () => {
    const { assertAcknowledged, guard } = refusingDepartures();
    const { service } = makeService([node()], [otherZone], {
      isLeader: false,
      zoneDepartures: guard,
    });

    await expect(
      service.update('node-uuid', { zoneId: 'zone-2' }),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.ControllerIsFollower },
    });
    expect(assertAcknowledged).not.toHaveBeenCalled();
  });

  it('asks nothing when the zone does not change', async () => {
    const { assertAcknowledged, guard } = refusingDepartures();
    const { service } = makeService([node()], [otherZone], {
      zoneDepartures: guard,
    });

    await service.update('node-uuid', {
      zoneId: 'zone-uuid',
      displayName: 'Bench',
    });

    expect(assertAcknowledged).not.toHaveBeenCalled();
  });

  it('checks an admit that moves an admitted node too', async () => {
    const { guard } = refusingDepartures();
    const { service, rows } = makeService([node()], [otherZone], {
      zoneDepartures: guard,
    });

    await expect(
      service.admit('node-uuid', { zoneId: 'zone-2' }),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor },
    });
    expect(rows[0].zoneId).toBe('zone-uuid');
  });
});

describe('NodesService edits alongside hellos', () => {
  it.each<[string, (service: NodesService) => Promise<unknown>]>([
    [
      'an edit',
      (service) => service.update('node-uuid', { displayName: 'Bench' }),
    ],
    ['a disable', (service) => service.disable('node-uuid')],
  ])(
    'waits for a hello being stored before %s, so it never writes back what the hello replaced',
    async (_change, change) => {
      const hellos = new Subject<NodeHello>();
      const { service, nodeRepository } = makeService([node()], [], {
        hardware: {
          hello$: hellos,
          availability$: EMPTY,
          settingsProblems$: EMPTY,
          recordAcceptedHello: vi.fn(),
        } as unknown as HardwareService,
      });
      service.onModuleInit();
      let storeHello = (): void => undefined;
      vi.mocked(nodeRepository.save).mockImplementationOnce(
        async (row) =>
          new Promise((resolve) => {
            storeHello = () => resolve(row as NodeEntity);
          }),
      );

      hellos.next(hello({ configRevision: 2, configId: 'config-2' }));
      await vi.waitFor(() => expect(nodeRepository.save).toHaveBeenCalled());
      const pendingChange = change(service);
      await new Promise((resolve) => setImmediate(resolve));
      const loadsBeforeTheHelloIsStored = vi.mocked(nodeRepository.findOne).mock
        .calls.length;
      storeHello();
      await pendingChange;

      expect(loadsBeforeTheHelloIsStored).toBe(1);
      expect(nodeRepository.findOne).toHaveBeenCalledTimes(2);
      service.onModuleDestroy();
    },
  );
});

describe('NodesService republishing a node whose configuration changed', () => {
  const quietHardware = {
    hello$: EMPTY,
    availability$: EMPTY,
    settingsProblems$: EMPTY,
  } as unknown as HardwareService;

  it.each(['a device edit', 'a configuration send or answer'])(
    'republishes the node after %s',
    async (source) => {
      const deviceChanges = new Subject<string>();
      const configurationChanges = new Subject<string>();
      const { service, publishNodeState } = makeService([node()], [], {
        hardware: quietHardware,
        devices: {
          nodeChanges$: deviceChanges,
        } as unknown as DevicesService,
        nodeConfigurations: {
          ...nodeConfigurationsWithNoHistory,
          changes$: configurationChanges,
        } as unknown as NodeConfigurationsService,
      });
      service.onModuleInit();

      const changes =
        source === 'a device edit' ? deviceChanges : configurationChanges;
      changes.next('node-uuid');

      await vi.waitFor(() =>
        expect(publishNodeState).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'node-uuid' }),
        ),
      );
      service.onModuleDestroy();
    },
  );
});

describe('NodesService node:state fan-out', () => {
  it('publishes a newly announced node as pending', async () => {
    const { service, publishNodeState } = makeService();
    await service.handleHello(hello({ nodeId: 'ghost' }));
    expect(publishNodeState).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'ghost', status: NodeStatus.Pending }),
    );
  });

  it('publishes a re-announce with its new agent version', async () => {
    const { service, publishNodeState } = makeService([
      node({ agentVersion: '0.9.0' }),
    ]);
    await service.handleHello(hello({ agentVersion: '1.0.0' }));
    expect(publishNodeState).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'elantris', agentVersion: '1.0.0' }),
    );
  });

  it('publishes a node coming online, and going offline again', async () => {
    const { service, publishNodeState } = makeService([node()]);
    await service.handleAvailability({
      nodeId: 'elantris',
      online: true,
      at: new Date(),
    });
    await service.handleAvailability({
      nodeId: 'elantris',
      online: false,
      at: new Date(),
    });
    expect(
      publishNodeState.mock.calls.map(([published]) => published.online),
    ).toEqual([true, false]);
  });

  it('publishes the release a node could be updated to, as the list does', async () => {
    const root = makeAgentReleasesRoot();
    writeBundle(root, AgentApp.Linux, '1.1.4');
    const agentReleases = new AgentReleasesService(root);
    await agentReleases.onModuleInit();
    const { service, publishNodeState } = makeService(
      [
        node({
          agentName: AgentApp.Linux,
          agentVersion: '1.1.3',
          capabilities: { ...CAPABILITIES, contractMinor: 1 },
        }),
      ],
      [],
      { agentReleases },
    );
    await service.handleAvailability({
      nodeId: 'elantris',
      online: true,
      at: new Date(),
    });
    expect(publishNodeState).toHaveBeenCalledWith(
      expect.objectContaining({ availableUpdate: '1.1.4' }),
    );
  });

  it('publishes nothing for a node that has never said hello', async () => {
    const { service, publishNodeState } = makeService();
    await service.handleAvailability({ nodeId: 'ghost', online: true, at: AT });
    expect(publishNodeState).not.toHaveBeenCalled();
  });

  it('publishes an admission and a disable, and returns what it published', async () => {
    const { service, publishNodeState } = makeService([
      node({ status: NodeStatus.Pending }),
    ]);
    const admitted = await service.admit('node-uuid', {});
    const disabled = await service.disable('node-uuid');
    expect(publishNodeState.mock.calls).toEqual([[admitted], [disabled]]);
    expect(disabled.status).toBe(NodeStatus.Disabled);
  });

  it('publishes an operator edit', async () => {
    const { service, publishNodeState } = makeService([node()]);
    await service.update('node-uuid', { displayName: 'North End' });
    expect(publishNodeState).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: 'North End' }),
    );
  });

  it('publishes nothing when an admit is refused', async () => {
    const { service, publishNodeState } = makeService([
      node({ status: NodeStatus.Pending }),
    ]);
    await expect(
      service.admit('node-uuid', { zoneId: 'no-such-zone' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(publishNodeState).not.toHaveBeenCalled();
  });
});

describe('NodesService online deadline', () => {
  const HEARD_AT = new Date('2026-01-10T12:00:00Z');
  const PAST_DEADLINE_SECONDS =
    (NODE_OFFLINE_AFTER_MS + ONLINE_SWEEP_INTERVAL_MS) / 1000;
  const BEFORE_DEADLINE_SECONDS = NODE_OFFLINE_AFTER_MS / 1000 - 60;

  function makeHeardService() {
    const clock = new FixedClock(HEARD_AT);
    const made = makeService([node()], [], { clock });
    return { ...made, clock };
  }

  async function hearNode(service: NodesService): Promise<void> {
    await service.handleAvailability({
      nodeId: 'elantris',
      online: true,
      at: HEARD_AT,
    });
  }

  function publishedOnline(
    publishNodeState: ReturnType<typeof vi.fn>,
  ): boolean[] {
    return publishNodeState.mock.calls.map(([published]) => published.online);
  }

  it('publishes a silent node as offline once the deadline passes', async () => {
    const { service, clock, publishNodeState } = makeHeardService();
    await hearNode(service);
    clock.advanceSeconds(BEFORE_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    clock.advanceSeconds(PAST_DEADLINE_SECONDS - BEFORE_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    await service.publishLapsedNodes();
    expect(publishedOnline(publishNodeState)).toEqual([true, false]);
  });

  it('keeps a node online while its readings keep coming', async () => {
    const { service, clock, publishNodeState } = makeHeardService();
    await hearNode(service);
    clock.advanceSeconds(BEFORE_DEADLINE_SECONDS);
    await service.noteReading('node-uuid', clock.now());
    clock.advanceSeconds(PAST_DEADLINE_SECONDS - BEFORE_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    expect(publishedOnline(publishNodeState)).toEqual([true]);
  });

  it('publishes a stale node as online as soon as a reading brings it back', async () => {
    const { service, clock, publishNodeState, latestReadingRows } =
      makeHeardService();
    await hearNode(service);
    clock.advanceSeconds(PAST_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    latestReadingRows.push({ nodeId: 'node-uuid', latest: clock.now() });
    await service.noteReading('node-uuid', clock.now());
    expect(publishedOnline(publishNodeState)).toEqual([true, false, true]);
  });

  it('leaves a node that said it was offline alone', async () => {
    const { service, clock, publishNodeState } = makeHeardService();
    await service.handleAvailability({
      nodeId: 'elantris',
      online: false,
      at: HEARD_AT,
    });
    clock.advanceSeconds(PAST_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    await service.noteReading('node-uuid', clock.now());
    expect(publishedOnline(publishNodeState)).toEqual([false]);
  });

  it('forgets a deleted node', async () => {
    const clock = new FixedClock(HEARD_AT);
    const { service, publishNodeState } = makeService(
      [node({ status: NodeStatus.Pending })],
      [],
      { clock },
    );
    await hearNode(service);
    await service.remove('node-uuid');
    clock.advanceSeconds(PAST_DEADLINE_SECONDS);
    await service.publishLapsedNodes();
    expect(publishNodeState).toHaveBeenCalledTimes(1);
  });
});

describe('NodesService board settings', () => {
  const HEATER = { id: 'heater-uuid', name: 'Heater', gpio: 5 } as DeviceEntity;

  function makeBoardService(overrides: Partial<NodeEntity> = {}) {
    return makeService(
      [node({ board: buildBoardReport(), ...overrides })],
      [],
      {
        deviceRows: [HEATER],
      },
    );
  }

  it("keeps the board a hello reports, and drops it with an older agent's", async () => {
    const { service, rows } = makeService([node()]);
    const board = buildBoardReport({ oneWirePin: 17 });

    await service.handleHello(hello({ board }));
    expect(rows[0].board).toEqual(board);

    await service.handleHello(hello());
    expect(rows[0].board).toBeNull();
  });

  it('never lets a hello change what a person chose', async () => {
    const boardSettings = { isI2cOn: true, oneWirePin: 17 };
    const { service, rows } = makeBoardService({ boardSettings });

    await service.handleHello(hello({ board: buildBoardReport() }));

    expect(rows[0].boardSettings).toEqual(boardSettings);
  });

  it('saves buses on pins nothing uses', async () => {
    const { service, rows } = makeBoardService();
    const boardSettings = { isI2cOn: true, oneWirePin: 17 };

    await service.update('node-uuid', { boardSettings });

    expect(rows[0].boardSettings).toEqual(boardSettings);
  });

  it.each([
    ['a device already uses the pin', { isI2cOn: false, oneWirePin: 5 }, {}],
    [
      'the node takes none',
      { isI2cOn: false, oneWirePin: 17 },
      { board: buildBoardReport({ takesSettings: false }) },
    ],
    [
      'the node reports no board',
      { isI2cOn: false, oneWirePin: 17 },
      { board: null },
    ],
  ])('refuses when %s', async (_case, boardSettings, overrides) => {
    const { service, rows } = makeBoardService(overrides);

    await expect(
      service.update('node-uuid', { boardSettings }),
    ).rejects.toMatchObject({ status: 409 });
    expect(rows[0].boardSettings).toBeUndefined();
  });

  it.each([
    [{ isI2cOn: true, oneWirePin: 3 }],
    [{ isI2cOn: false, oneWirePin: 40 }],
    [{ isI2cOn: false, oneWirePin: 4.5 }],
    [{ isI2cOn: 'yes', oneWirePin: null }],
    [{ isI2cOn: false }],
    [{ isI2cOn: false, oneWirePin: null, spi: true }],
  ])('refuses %j as no board setting', async (boardSettings) => {
    const { service } = makeBoardService();

    await expect(
      service.update('node-uuid', {
        boardSettings: boardSettings as BoardSettings,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
