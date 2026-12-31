import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { FindOperator, type Repository } from 'typeorm';
import {
  ApiErrorCode,
  NodeConfigurationOutcome,
  NodeStatus,
  type BoardReport,
  type NodeCapabilities,
  type NodeConfigurationRequest,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import type { DeviceEntity } from '../devices/models';
import { buildHelloPayload } from '../hardware/fake-broker-client.fixtures';
import {
  HardwareError,
  type HardwareService,
  type NodeConfigResultReport,
} from '../hardware/hardware.service';
import { decodeHello } from '../hardware/mqtt-codec';
import type { SensorReadingEntity } from '../readings/models';
import { buildBoardReport } from './board-report.fixtures';
import type { NodeConfigurationEntity, NodeEntity } from './models';
import { NODE_CONFIGURATION_ANSWER_TIMEOUT_MS } from './node-configuration-rules';
import { NodeConfigurationsService } from './node-configurations.service';

const NOW = new Date('2026-12-01T12:00:00Z');
const SENSOR = { kind: 'scd4x' as const, sampleIntervalS: 10 };

function capabilitiesOnMinor(contractMinor: number): NodeCapabilities {
  return { contractVersion: 1, contractMinor, sensors: [], hasRtc: true };
}

function taldain(overrides: Partial<NodeEntity> = {}): NodeEntity {
  return {
    id: 'taldain-uuid',
    slug: 'taldain',
    status: NodeStatus.Admitted,
    online: true,
    lastSeenAt: NOW,
    takesConfig: true,
    configRevision: null,
    configId: null,
    settingsProblem: null,
    sensorSettings: SENSOR,
    capabilities: capabilitiesOnMinor(7),
    deadManS: null,
    runningDeadManS: 30,
    ...overrides,
  } as NodeEntity;
}

function device(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
  return {
    id: 'fan-uuid',
    nodeId: 'taldain-uuid',
    name: 'Exhaust Fan',
    gpio: 20,
    onLevel: 0,
    isOnWhenCutOff: false,
    ...overrides,
  } as DeviceEntity;
}

// The fan is active-low and off when cut off, so its line rests high.
const CONFIRMED: NodeConfigurationRequest = {
  sensor: SENSOR,
  lines: [{ pin: 20, failsafe: 1 }],
};

function matches(
  row: NodeConfigurationEntity,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([field, value]) => {
    const stored = row[field as keyof NodeConfigurationEntity];
    return value instanceof FindOperator
      ? (value.value as unknown[]).includes(stored)
      : stored === value;
  });
}

function byRevisionNewestFirst(
  first: NodeConfigurationEntity,
  second: NodeConfigurationEntity,
): number {
  return second.revision - first.revision;
}

interface Scenario {
  nodes?: NodeEntity[];
  devices?: DeviceEntity[];
  isLeader?: boolean;
  hasRecentReading?: boolean;
}

function makeService({
  nodes = [taldain()],
  devices = [device()],
  isLeader = true,
  hasRecentReading = true,
}: Scenario = {}) {
  const sendRows: NodeConfigurationEntity[] = [];
  const withNode = (row: NodeConfigurationEntity) => ({
    ...row,
    node: nodes.find((node) => node.id === row.nodeId) as NodeEntity,
  });
  const nodeRepository = {
    findOne: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        nodes.find((node) => node.id === where.id) ?? null,
    ),
  } as unknown as Repository<NodeEntity>;
  const sendRepository = {
    create: (fields: NodeConfigurationEntity) => ({ ...fields }),
    save: vi.fn(async (row: NodeConfigurationEntity) => {
      const index = sendRows.findIndex((stored) => stored.id === row.id);
      if (index === -1) sendRows.push(row);
      else sendRows[index] = row;
      return row;
    }),
    find: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      sendRows
        .filter((row) => matches(row, where))
        .sort(byRevisionNewestFirst)
        .map(withNode),
    ),
    findOne: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      const [found] = sendRows
        .filter((row) => matches(row, where))
        .sort(byRevisionNewestFirst);
      return found ? withNode(found) : null;
    }),
  } as unknown as Repository<NodeConfigurationEntity>;
  const deviceRepository = {
    find: vi.fn(async ({ where }: { where: { nodeId: unknown } }) =>
      devices.filter((candidate) =>
        where.nodeId instanceof FindOperator
          ? (where.nodeId.value as unknown[]).includes(candidate.nodeId)
          : candidate.nodeId === where.nodeId,
      ),
    ),
  } as unknown as Repository<DeviceEntity>;
  const clock = new FixedClock(NOW);
  const readingRepository = {
    findOne: async () => (hasRecentReading ? { createdAt: clock.now() } : null),
  } as unknown as Repository<SensorReadingEntity>;

  const results = new Subject<NodeConfigResultReport>();
  const sendNodeConfig = vi.fn(async () => undefined);
  const hardware = {
    isLeader,
    sendNodeConfig,
    nodeConfigResults$: results.asObservable(),
  } as unknown as HardwareService;

  const service = new NodeConfigurationsService(
    nodeRepository,
    sendRepository,
    deviceRepository,
    readingRepository,
    hardware,
    clock,
  );
  service.onModuleInit();
  const changes = vi.fn();
  service.changes$.subscribe(changes);

  async function answer(overrides: Partial<NodeConfigResultReport> = {}) {
    const [sent] = sendRows;
    results.next({
      nodeId: 'taldain',
      id: sent.id,
      revision: sent.revision,
      accepted: true,
      reason: null,
      refusedPins: [],
      ...overrides,
    });
    await settle();
  }

  function reportRunningFirstSend(): void {
    nodes[0].configRevision = sendRows[0].revision;
    nodes[0].configId = sendRows[0].id;
  }

  return {
    service,
    sendRows,
    sendNodeConfig,
    clock,
    changes,
    answer,
    nodes,
    reportRunningFirstSend,
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

async function expectConflict(
  attempt: Promise<unknown>,
  code: ApiErrorCode,
  message?: RegExp,
): Promise<void> {
  await expect(attempt).rejects.toMatchObject({
    response: {
      code,
      ...(message ? { message: expect.stringMatching(message) } : {}),
    },
  });
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('NodeConfigurationsService.send', () => {
  it('sends the sensor and each device line at its failsafe level, and records it sent', async () => {
    const { service, sendRows, sendNodeConfig, changes } = makeService();

    await service.send('taldain-uuid', CONFIRMED);

    expect(sendNodeConfig).toHaveBeenCalledWith('taldain', {
      id: sendRows[0].id,
      revision: 1,
      sensor: SENSOR,
      lines: [{ pin: 20, failsafe: 1 }],
      deadManS: null,
      boardSettings: null,
    });
    expect(sendRows[0]).toMatchObject({
      nodeId: 'taldain-uuid',
      revision: 1,
      outcome: NodeConfigurationOutcome.Sent,
      refusedPins: [],
      sentAt: NOW,
      answeredAt: null,
    });
    expect(changes).toHaveBeenCalledWith('taldain-uuid');
  });

  it('counts revisions up from the last one sent to that node', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer({ accepted: false, reason: 'no' });

    await service.send('taldain-uuid', CONFIRMED);

    expect(sendRows.map((row) => row.revision)).toEqual([1, 2]);
  });

  it('counts up from the revision the node runs when another leader sent it', async () => {
    const { service, sendRows, nodes } = makeService({
      nodes: [taldain({ configRevision: 4 })],
    });

    await service.send('taldain-uuid', CONFIRMED);
    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(sendRows[0].revision).toBe(5);
    expect(summary?.isUpToDate).toBe(false);
  });

  it("refuses what the person did not see, so another browser's edit is never sent unseen", async () => {
    const { service, sendNodeConfig } = makeService();

    await expectConflict(
      service.send('taldain-uuid', {
        sensor: SENSOR,
        lines: [{ pin: 20, failsafe: 0 }],
      }),
      ApiErrorCode.ConfigurationChanged,
    );
    expect(sendNodeConfig).not.toHaveBeenCalled();
  });

  it('treats the same settings written in another order as the same', async () => {
    const { service, sendNodeConfig } = makeService({
      devices: [device(), device({ id: 'co2-uuid', name: 'CO2', gpio: 16 })],
    });

    await service.send('taldain-uuid', {
      sensor: { sampleIntervalS: 10, kind: 'scd4x' },
      lines: [
        { pin: 20, failsafe: 1 },
        { pin: 16, failsafe: 1 },
      ],
    });

    expect(sendNodeConfig).toHaveBeenCalled();
  });

  it.each<[string, Scenario, ApiErrorCode, RegExp]>([
    [
      'a follower',
      { isLeader: false },
      ApiErrorCode.ControllerIsFollower,
      /follower/,
    ],
    [
      'a pending node',
      { nodes: [taldain({ status: NodeStatus.Pending })] },
      ApiErrorCode.NodeNotAdmitted,
      /not admitted/,
    ],
    [
      'a node run from agent.toml',
      { nodes: [taldain({ takesConfig: false })] },
      ApiErrorCode.ConfigurationNotSendable,
      /configured on the agent itself/,
    ],
    [
      'an offline node',
      { nodes: [taldain({ online: false })], hasRecentReading: false },
      ApiErrorCode.NodeOffline,
      /offline/,
    ],
    [
      'a device with no failsafe choice',
      { devices: [device({ isOnWhenCutOff: null })] },
      ApiErrorCode.ConfigurationNotSendable,
      /Exhaust Fan/,
    ],
  ])('refuses to send from %s', async (_case, scenario, code, message) => {
    const { service, sendNodeConfig, sendRows } = makeService(scenario);

    await expectConflict(
      service.send('taldain-uuid', CONFIRMED),
      code,
      message,
    );
    expect(sendNodeConfig).not.toHaveBeenCalled();
    expect(sendRows).toHaveLength(0);
  });

  it('records the send before publishing it', async () => {
    const { service, sendNodeConfig, sendRows } = makeService();
    const rowsWhilePublishing: number[] = [];
    sendNodeConfig.mockImplementationOnce(async () => {
      rowsWhilePublishing.push(sendRows.length);
    });

    await service.send('taldain-uuid', CONFIRMED);

    expect(rowsWhilePublishing).toEqual([1]);
  });

  // A publish that timed out may still reach the node, which can claim its lines.
  it('keeps a send the broker did not confirm, takes its late answer, and never reuses its revision', async () => {
    const { service, sendNodeConfig, sendRows, answer } = makeService();
    sendNodeConfig.mockRejectedValueOnce(
      new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        'the broker did not acknowledge it within 5000ms',
      ),
    );

    await expect(service.send('taldain-uuid', CONFIRMED)).rejects.toThrow();
    expect(sendRows[0]).toMatchObject({
      revision: 1,
      outcome: NodeConfigurationOutcome.NoAnswer,
      reason: expect.stringMatching(
        /not confirmed sent: .*did not acknowledge/,
      ),
    });

    await answer();
    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.Accepted);

    await service.send('taldain-uuid', CONFIRMED);
    expect(sendRows.map((row) => row.revision)).toEqual([1, 2]);
  });

  it('refuses a confirmation whose probes differ from what would be sent', async () => {
    const probes = [{ rom: '28-0123456789ab', sensorId: 'pipe' }];
    const { service, sendNodeConfig } = makeService({
      nodes: [taldain({ sensorSettings: { kind: 'ds18b20', probes } })],
      devices: [],
    });

    await expectConflict(
      service.send('taldain-uuid', {
        sensor: {
          kind: 'ds18b20',
          probes: [{ rom: '28-0123456789ab', sensorId: 'tank' }],
        },
        lines: [],
      }),
      ApiErrorCode.ConfigurationChanged,
    );
    expect(sendNodeConfig).not.toHaveBeenCalled();
  });

  it('sends a heater that stays on when cut off at its on level', async () => {
    const heater = device({
      id: 'heater-uuid',
      name: 'Heat Tape',
      gpio: 5,
      onLevel: 1,
      isOnWhenCutOff: true,
    });
    const { service, sendNodeConfig } = makeService({ devices: [heater] });

    await service.send('taldain-uuid', {
      sensor: SENSOR,
      lines: [{ pin: 5, failsafe: 1 }],
    });

    expect(sendNodeConfig).toHaveBeenCalledWith(
      'taldain',
      expect.objectContaining({ lines: [{ pin: 5, failsafe: 1 }] }),
    );
  });
});

describe("NodeConfigurationsService and a node's dead-man", () => {
  const CONFIRMED_WITH_DEAD_MAN = { ...CONFIRMED, deadManS: 600 };

  it('sends the dead-man chosen and confirmed, and records it with the send', async () => {
    const { service, sendRows, sendNodeConfig } = makeService({
      nodes: [taldain({ deadManS: 600 })],
    });

    await service.send('taldain-uuid', CONFIRMED_WITH_DEAD_MAN);

    expect(sendNodeConfig).toHaveBeenCalledWith(
      'taldain',
      expect.objectContaining({ deadManS: 600 }),
    );
    expect(sendRows[0].deadManS).toBe(600);
  });

  it.each([
    ['another time', { ...CONFIRMED, deadManS: 120 }],
    ['none', { ...CONFIRMED, deadManS: null }],
    ['a page older than the dead-man', CONFIRMED],
  ])(
    'sends nothing when the confirmation named %s',
    async (_name, confirmed) => {
      const { service, sendNodeConfig } = makeService({
        nodes: [taldain({ deadManS: 600 })],
      });

      await expectConflict(
        service.send('taldain-uuid', confirmed),
        ApiErrorCode.ConfigurationChanged,
      );
      expect(sendNodeConfig).not.toHaveBeenCalled();
    },
  );

  // Those agents ignore the field and answer accepted, still running 30 s.
  it.each([5, 6])(
    'still sends a node on contract 1.%s its sensor and lines, without a dead-man saved before a rollback',
    async (contractMinor) => {
      const { service, sendRows, sendNodeConfig, nodes } = makeService({
        nodes: [
          taldain({
            capabilities: capabilitiesOnMinor(contractMinor),
            deadManS: 600,
            runningDeadManS: null,
          }),
        ],
      });

      await service.send('taldain-uuid', CONFIRMED);

      expect(sendNodeConfig).toHaveBeenCalledWith(
        'taldain',
        expect.objectContaining({
          sensor: SENSOR,
          lines: CONFIRMED.lines,
          deadManS: null,
        }),
      );
      expect(sendRows[0].deadManS).toBeNull();
      const summary = (
        await service.summarize([{ node: nodes[0], isOnline: true }])
      ).get('taldain-uuid');
      expect(summary?.deadMan).toEqual({
        chosenS: 600,
        runningS: null,
        isSettable: false,
      });
    },
  );

  it('is not up to date while the node runs another dead-man than the one chosen', async () => {
    const { service, answer, nodes, reportRunningFirstSend } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    reportRunningFirstSend();
    nodes[0].deadManS = 600;

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.isUpToDate).toBe(false);
    expect(summary?.deadMan).toEqual({
      chosenS: 600,
      runningS: 30,
      isSettable: true,
    });
  });

  it.each([
    [30, false],
    [600, true],
  ])(
    'with 600 s sent and the agent reporting %s s, up to date is %s',
    async (runningDeadManS, isUpToDate) => {
      const { service, answer, nodes, reportRunningFirstSend } = makeService({
        nodes: [taldain({ deadManS: 600, runningDeadManS })],
      });
      await service.send('taldain-uuid', CONFIRMED_WITH_DEAD_MAN);
      await answer();
      reportRunningFirstSend();

      const summary = (
        await service.summarize([{ node: nodes[0], isOnline: true }])
      ).get('taldain-uuid');

      expect(summary?.isUpToDate).toBe(isUpToDate);
    },
  );
});

describe('NodeConfigurationsService results', () => {
  it('records an acceptance', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);

    await answer();

    expect(sendRows[0]).toMatchObject({
      outcome: NodeConfigurationOutcome.Accepted,
      answeredAt: NOW,
    });
  });

  it('records a refusal with its reason and each refused pin', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    const refusedPins = [{ pin: 20, reason: 'BCM 20: busy' }];

    await answer({
      accepted: false,
      reason: 'it names pins this node will not claim',
      refusedPins,
    });

    expect(sendRows[0]).toMatchObject({
      outcome: NodeConfigurationOutcome.Refused,
      reason: 'it names pins this node will not claim',
      refusedPins,
    });
  });

  it('ignores an answer from another node, which cannot speak for this one', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);

    await answer({ nodeId: 'patji' });

    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.Sent);
  });

  it('marks a send unanswered after the timeout, and takes a late answer after that', async () => {
    const { service, sendRows, clock, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);

    clock.advanceSeconds(NODE_CONFIGURATION_ANSWER_TIMEOUT_MS / 1000);
    await service.sweepUnansweredSends();
    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.NoAnswer);

    await answer();
    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.Accepted);
  });

  it('ignores an answer naming the right command but another revision', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);

    await answer({ revision: 7 });

    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.Sent);
  });

  it('keeps a first answer when the same one arrives again', async () => {
    const { service, sendRows, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();

    await answer({ accepted: false, reason: 'a repeat' });

    expect(sendRows[0].outcome).toBe(NodeConfigurationOutcome.Accepted);
  });
});

describe('NodeConfigurationsService.summarize', () => {
  it('is up to date once the node runs the accepted revision and nothing changed since', async () => {
    const { service, answer, nodes, reportRunningFirstSend } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    reportRunningFirstSend();

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary).toMatchObject({
      takesConfig: true,
      runningRevision: 1,
      cannotSendBecause: null,
      isUpToDate: true,
      lastSend: { revision: 1, outcome: NodeConfigurationOutcome.Accepted },
      runningSend: { revision: 1, lines: CONFIRMED.lines },
    });
    expect(summary?.lines).toEqual([
      {
        deviceId: 'fan-uuid',
        deviceName: 'Exhaust Fan',
        pin: 20,
        onLevel: 0,
        isOnWhenCutOff: false,
        failsafe: 1,
      },
    ]);
  });

  it('is not up to date once a device changed after the node took its settings', async () => {
    const fan = device();
    const { service, answer, nodes, reportRunningFirstSend } = makeService({
      devices: [fan],
    });
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    reportRunningFirstSend();
    fan.isOnWhenCutOff = true;

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.isUpToDate).toBe(false);
  });

  it('is not up to date while a device has no failsafe choice, even if the rest matches', async () => {
    const undecided = device({
      id: 'light-uuid',
      name: 'Grow Light',
      gpio: 21,
      isOnWhenCutOff: null,
    });
    const devices = [device()];
    const { service, answer, nodes, reportRunningFirstSend } = makeService({
      devices,
    });
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    reportRunningFirstSend();
    devices.push(undecided);

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.isUpToDate).toBe(false);
    expect(summary?.cannotSendBecause).toMatch(/Grow Light/);
  });

  // Each leader numbers its own sends, so a failover and back can leave the node on another's revision 1.
  it("is not up to date on another leader's send under the same revision", async () => {
    const { service, answer, nodes } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    nodes[0].configRevision = 1;
    nodes[0].configId = 'another-leaders-send';

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.isUpToDate).toBe(false);
    expect(summary?.runningSend).toBeNull();
  });

  it('names no running send when the node reports another revision under its id', async () => {
    const { service, answer, nodes, reportRunningFirstSend } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    reportRunningFirstSend();
    nodes[0].configRevision = 2;

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.runningSend).toBeNull();
    expect(summary?.isUpToDate).toBe(false);
  });

  it('is up to date on a send whose answer was lost, since the node names it', async () => {
    const { service, clock, nodes, reportRunningFirstSend } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    clock.advanceSeconds(NODE_CONFIGURATION_ANSWER_TIMEOUT_MS / 1000);
    await service.sweepUnansweredSends();
    reportRunningFirstSend();

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary?.isUpToDate).toBe(true);
  });

  it("says why it cannot send, and shows the node's own settings problem", async () => {
    const node = taldain({
      settingsProblem: "could not claim the saved settings' lines",
    });
    const { service } = makeService({ nodes: [node] });

    const summary = (await service.summarize([{ node, isOnline: false }])).get(
      'taldain-uuid',
    );

    expect(summary?.cannotSendBecause).toMatch(/offline/);
    expect(summary?.settingsProblem).toMatch(/could not claim/);
  });
});

describe('NodeConfigurationsService.findHistory', () => {
  it('lists every send, newest first', async () => {
    const { service, answer } = makeService();
    await service.send('taldain-uuid', CONFIRMED);
    await answer();
    await service.send('taldain-uuid', CONFIRMED);

    const history = await service.findHistory('taldain-uuid');

    expect(history.map((send) => [send.revision, send.outcome])).toEqual([
      [2, NodeConfigurationOutcome.Sent],
      [1, NodeConfigurationOutcome.Accepted],
    ]);
  });
});

describe('NodeConfigurationsService board settings', () => {
  const BUSES = { isI2cOn: true, oneWirePin: 17 };

  function makeBoardService(node: Partial<NodeEntity> = {}) {
    return makeService({
      nodes: [
        taldain({
          capabilities: capabilitiesOnMinor(8),
          board: buildBoardReport(),
          boardSettings: BUSES,
          ...node,
        }),
      ],
    });
  }

  function readBoardFromHello(contractMinor: number): BoardReport | null {
    const decoded = decodeHello(
      buildHelloPayload({
        capabilities: capabilitiesOnMinor(contractMinor),
        board: buildBoardReport(),
      }),
      'taldain',
      NOW,
    );
    return decoded.ok ? decoded.value.board : null;
  }

  // As a rollback leaves it: both settings saved, whatever the agent there now can take.
  it.each([
    [6, { deadManS: null, boardSettings: null }],
    [7, { deadManS: 600, boardSettings: null }],
    [8, { deadManS: 600, boardSettings: BUSES }],
  ])(
    'sends a node on contract 1.%s only what that contract carries, with both settings saved',
    async (contractMinor, carried) => {
      const { service, sendRows, sendNodeConfig } = makeBoardService({
        capabilities: capabilitiesOnMinor(contractMinor),
        board: readBoardFromHello(contractMinor),
        deadManS: 600,
      });

      await service.send('taldain-uuid', { ...CONFIRMED, ...carried });

      expect(sendNodeConfig).toHaveBeenCalledWith(
        'taldain',
        expect.objectContaining({ lines: CONFIRMED.lines, ...carried }),
      );
      expect(sendRows[0]).toMatchObject(carried);
    },
  );

  it('stays up to date when an agent rolled back to 1.7 still runs the send that carried both', async () => {
    const { service, nodes, reportRunningFirstSend } = makeBoardService({
      deadManS: 600,
      runningDeadManS: 600,
    });
    await service.send('taldain-uuid', {
      ...CONFIRMED,
      deadManS: 600,
      boardSettings: BUSES,
    });
    reportRunningFirstSend();
    nodes[0].capabilities = capabilitiesOnMinor(7);
    nodes[0].board = readBoardFromHello(7);

    const summary = (
      await service.summarize([{ node: nodes[0], isOnline: true }])
    ).get('taldain-uuid');

    expect(summary).toMatchObject({ isUpToDate: true, boardSettings: null });
  });

  describe('boot levels a node can no longer change', () => {
    const GIVEN_LEVELS = [{ pin: 20, level: 1 }];

    async function sendWithBuses(node?: Partial<NodeEntity>) {
      const board = makeBoardService(node);
      await board.service.send('taldain-uuid', {
        ...CONFIRMED,
        boardSettings: BUSES,
      });
      const [rolledBackNode] = board.nodes;
      return {
        ...board,
        rollBackTo(contractMinor: number) {
          rolledBackNode.capabilities = capabilitiesOnMinor(contractMinor);
          rolledBackNode.board = readBoardFromHello(contractMinor);
        },
        readStrandedLevels: async () =>
          (
            await board.service.summarize([
              { node: rolledBackNode, isOnline: true },
            ])
          ).get('taldain-uuid')?.strandedBootLevels,
      };
    }

    it('names what an accepted send gave the boot file, once the agent rolls itself back to 1.7', async () => {
      const { answer, rollBackTo, readStrandedLevels } = await sendWithBuses();
      await answer();
      expect(await readStrandedLevels()).toEqual([]);

      rollBackTo(7);

      expect(await readStrandedLevels()).toEqual(GIVEN_LEVELS);
    });

    it('still names them after a send that carried no board settings', async () => {
      const { service, sendRows, answer, rollBackTo, readStrandedLevels } =
        await sendWithBuses();
      await answer();
      rollBackTo(7);

      await service.send('taldain-uuid', CONFIRMED);

      expect(sendRows).toHaveLength(2);
      expect(await readStrandedLevels()).toEqual(GIVEN_LEVELS);
    });

    it('counts a send whose answer was lost when the node names it', async () => {
      const { reportRunningFirstSend, rollBackTo, readStrandedLevels } =
        await sendWithBuses();
      rollBackTo(7);
      expect(await readStrandedLevels()).toEqual([]);

      reportRunningFirstSend();

      expect(await readStrandedLevels()).toEqual(GIVEN_LEVELS);
    });

    it('names none from a send the node refused', async () => {
      const { answer, rollBackTo, readStrandedLevels } = await sendWithBuses();
      await answer({ accepted: false, reason: 'no such pin' });

      rollBackTo(7);

      expect(await readStrandedLevels()).toEqual([]);
    });

    it('names none for a node that never had board settings', async () => {
      const { service, nodes, answer } = makeBoardService({
        capabilities: capabilitiesOnMinor(7),
        board: null,
      });
      await service.send('taldain-uuid', CONFIRMED);
      await answer();

      const summary = (
        await service.summarize([{ node: nodes[0], isOnline: true }])
      ).get('taldain-uuid');

      expect(summary?.strandedBootLevels).toEqual([]);
    });
  });

  it('sends the buses a person confirmed, and keeps them with the send', async () => {
    const { service, sendRows, sendNodeConfig } = makeBoardService();

    await service.send('taldain-uuid', { ...CONFIRMED, boardSettings: BUSES });

    expect(sendNodeConfig).toHaveBeenCalledWith(
      'taldain',
      expect.objectContaining({ boardSettings: BUSES }),
    );
    expect(sendRows[0].boardSettings).toEqual(BUSES);
  });

  it.each([
    ['other buses', { isI2cOn: false, oneWirePin: null }],
    ['none at all', undefined],
  ])(
    'sends nothing when the page confirmed %s',
    async (_case, boardSettings) => {
      const { service, sendNodeConfig } = makeBoardService();

      await expectConflict(
        service.send('taldain-uuid', { ...CONFIRMED, boardSettings }),
        ApiErrorCode.ConfigurationChanged,
      );
      expect(sendNodeConfig).not.toHaveBeenCalled();
    },
  );

  it('never sends the field to a node that cannot write them', async () => {
    const { service, sendNodeConfig } = makeBoardService({ board: null });

    await service.send('taldain-uuid', CONFIRMED);

    expect(sendNodeConfig).toHaveBeenCalledWith(
      'taldain',
      expect.objectContaining({ boardSettings: null }),
    );
  });

  it('calls a node out of date until one confirmed send gives it its boot levels', async () => {
    const { service, nodes, reportRunningFirstSend } = makeBoardService({
      board: null,
      boardSettings: null,
    });
    const isUpToDate = async () =>
      (await service.summarize([{ node: nodes[0], isOnline: true }])).get(
        'taldain-uuid',
      )?.isUpToDate;
    await service.send('taldain-uuid', CONFIRMED);
    reportRunningFirstSend();
    expect(await isUpToDate()).toBe(true);

    nodes[0].board = buildBoardReport();

    expect(await isUpToDate()).toBe(false);
  });

  it.each([
    ['chosen', { boardSettings: { isI2cOn: false, oneWirePin: 20 } }],
    ['set by hand', { board: buildBoardReport({ oneWirePinSetByHand: 20 }) }],
    ['still running', { board: buildBoardReport({ oneWirePin: 20 }) }],
  ])('refuses while a device is on a 1-wire pin %s', async (_case, node) => {
    const { service } = makeBoardService(node);

    await expectConflict(
      service.send('taldain-uuid', CONFIRMED),
      ApiErrorCode.ConfigurationNotSendable,
      /Exhaust Fan is on BCM 20, which carries 1-wire/,
    );
  });
});
