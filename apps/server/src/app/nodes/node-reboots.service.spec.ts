import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { ApiErrorCode, NodeRebootOutcome, NodeStatus } from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import {
  HardwareError,
  UnconfirmedCommandError,
  type HardwareService,
} from '../hardware/hardware.service';
import type { SensorReadingEntity } from '../readings/models';
import { buildBoardReport } from './board-report.fixtures';
import type { NodeEntity, NodeRebootEntity } from './models';
import {
  NodeRebootsService,
  REBOOT_ANSWER_TIMEOUT_MS,
} from './node-reboots.service';

const NOW = new Date('2026-12-26T12:00:00Z');
const NODE_ID = 'taldain-uuid';
const SHOWN_BOOT_ID = 'host-boot-1';
const ANSWER_TIMEOUT_SECONDS = REBOOT_ANSWER_TIMEOUT_MS / 1000;

function taldain(overrides: Partial<NodeEntity> = {}): NodeEntity {
  return {
    id: NODE_ID,
    slug: 'taldain',
    status: NodeStatus.Admitted,
    online: true,
    lastSeenAt: NOW,
    board: buildBoardReport(),
    ...overrides,
  } as NodeEntity;
}

function makeService(
  node = taldain(),
  isLeader = true,
  rows: NodeRebootEntity[] = [],
) {
  const nodes = {
    findOne: async ({ where }: { where: { id: string } }) =>
      where.id === node.id ? node : null,
  } as unknown as Repository<NodeEntity>;
  const reboots = {
    create: (fields: NodeRebootEntity) => ({ ...fields }),
    save: async (row: NodeRebootEntity) => {
      rows.push(row);
      return row;
    },
    find: async () => rows,
    delete: async ({ id }: { id: string }) => {
      rows.splice(
        rows.findIndex((row) => row.id === id),
        1,
      );
    },
  } as unknown as Repository<NodeRebootEntity>;
  const readings = {
    findOne: async () => null,
  } as unknown as Repository<SensorReadingEntity>;
  const sendReboot = vi.fn(async () => undefined);
  const clock = new FixedClock(NOW);
  const service = new NodeRebootsService(
    nodes,
    reboots,
    readings,
    { isLeader, sendReboot } as unknown as HardwareService,
    clock,
  );
  const changes = vi.fn();
  service.changes$.subscribe(changes);
  const readLastReboot = async () =>
    (await service.summarize([node])).get(NODE_ID);
  return { service, node, rows, sendReboot, clock, changes, readLastReboot };
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('NodeRebootsService.order', () => {
  it('records the order, then sends it under the same id', async () => {
    const { service, rows, sendReboot, readLastReboot } = makeService();

    await service.order(NODE_ID, SHOWN_BOOT_ID);

    expect(rows).toHaveLength(1);
    expect(sendReboot).toHaveBeenCalledWith('taldain', rows[0].id);
    expect(await readLastReboot()).toMatchObject({
      outcome: NodeRebootOutcome.Ordered,
      orderedAt: NOW.toISOString(),
    });
  });

  it.each([
    ['from a follower', taldain(), false, ApiErrorCode.ControllerIsFollower],
    [
      'to a node nobody admitted',
      taldain({ status: NodeStatus.Pending }),
      true,
      ApiErrorCode.NodeNotAdmitted,
    ],
    [
      'to a node whose agent reports no board',
      taldain({ board: null }),
      true,
      ApiErrorCode.NodeNotRebootable,
    ],
    [
      'to a node with no reboot helper',
      taldain({ board: buildBoardReport({ takesReboot: false }) }),
      true,
      ApiErrorCode.NodeNotRebootable,
    ],
    [
      'to a node that is offline',
      taldain({ online: false }),
      true,
      ApiErrorCode.NodeOffline,
    ],
  ])('sends nothing %s', async (_case, node, isLeader, code) => {
    const { service, sendReboot, rows } = makeService(node, isLeader);

    await expect(service.order(NODE_ID, SHOWN_BOOT_ID)).rejects.toMatchObject({
      response: { code },
    });
    expect(sendReboot).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it('answers 404 for a node it does not know', async () => {
    const { service } = makeService();
    await expect(service.order('nobody', SHOWN_BOOT_ID)).rejects.toMatchObject({
      response: { code: ApiErrorCode.NotFound },
    });
  });

  it.each([['host-boot-0'], [null]])(
    'refuses a page that showed boot %s of a board that has started again since',
    async (shownHostBootId) => {
      const { service, sendReboot, rows } = makeService();

      await expect(
        service.order(NODE_ID, shownHostBootId),
      ).rejects.toMatchObject({
        response: {
          code: ApiErrorCode.NodeNotRebootable,
          message: expect.stringContaining('has started again since'),
        },
      });
      expect(sendReboot).not.toHaveBeenCalled();
      expect(rows).toEqual([]);
    },
  );

  it('orders one for a board that names no boot, when the page showed none', async () => {
    const { service, sendReboot } = makeService(
      taldain({ board: buildBoardReport({ hostBootId: null }) }),
    );

    await service.order(NODE_ID, null);

    expect(sendReboot).toHaveBeenCalledTimes(1);
  });

  it('orders one reboot however many times it is pressed', async () => {
    const { service, sendReboot } = makeService();

    const presses = await Promise.allSettled([
      service.order(NODE_ID, SHOWN_BOOT_ID),
      service.order(NODE_ID, SHOWN_BOOT_ID),
    ]);

    expect(presses.map((press) => press.status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(sendReboot).toHaveBeenCalledTimes(1);
  });

  it('keeps an order the broker did not confirm, since the node may still carry it out', async () => {
    const { service, rows, sendReboot, clock, changes, readLastReboot } =
      makeService();
    sendReboot.mockRejectedValueOnce(
      new UnconfirmedCommandError(
        ApiErrorCode.HardwareUnreachable,
        'the broker did not acknowledge it',
      ),
    );

    await expect(service.order(NODE_ID, SHOWN_BOOT_ID)).rejects.toMatchObject({
      response: { code: ApiErrorCode.HardwareUnreachable },
    });
    expect(rows).toHaveLength(1);
    expect((await readLastReboot())?.outcome).toBe(NodeRebootOutcome.Ordered);

    changes.mockClear();
    clock.advanceSeconds(ANSWER_TIMEOUT_SECONDS);
    service.announceUnansweredReboots();
    expect(changes).toHaveBeenCalledExactlyOnceWith(NODE_ID);
    expect((await readLastReboot())?.outcome).toBe(NodeRebootOutcome.NoAnswer);
  });

  it('withdraws an order that never left, tells the page and lets it be ordered again at once', async () => {
    const { service, rows, sendReboot, clock, changes, readLastReboot } =
      makeService();
    sendReboot.mockRejectedValueOnce(
      new HardwareError(
        ApiErrorCode.HardwareUnreachable,
        'Not connected to the broker, so nothing was sent',
      ),
    );

    await expect(service.order(NODE_ID, SHOWN_BOOT_ID)).rejects.toMatchObject({
      response: { code: ApiErrorCode.HardwareUnreachable },
    });
    expect(rows).toEqual([]);
    expect(await readLastReboot()).toBeUndefined();
    expect(changes).toHaveBeenCalledExactlyOnceWith(NODE_ID);

    clock.advanceSeconds(ANSWER_TIMEOUT_SECONDS);
    service.announceUnansweredReboots();
    expect(changes).toHaveBeenCalledTimes(1);

    clock.advanceSeconds(-ANSWER_TIMEOUT_SECONDS);
    await service.order(NODE_ID, SHOWN_BOOT_ID);
    expect(sendReboot).toHaveBeenCalledTimes(2);
  });
});

describe('NodeRebootsService after a server restart', () => {
  it('still tells the page when an order from before it goes unanswered', async () => {
    const beforeRestart = makeService();
    await beforeRestart.service.order(NODE_ID, SHOWN_BOOT_ID);
    const { service, clock, changes } = makeService(
      beforeRestart.node,
      true,
      beforeRestart.rows,
    );

    await service.onModuleInit();
    service.announceUnansweredReboots();
    expect(changes).not.toHaveBeenCalled();

    clock.advanceSeconds(ANSWER_TIMEOUT_SECONDS);
    service.announceUnansweredReboots();
    expect(changes).toHaveBeenCalledExactlyOnceWith(NODE_ID);
  });
});

describe('NodeRebootsService.summarize', () => {
  it('says it rebooted once the board reports another boot', async () => {
    const { service, node, readLastReboot } = makeService();
    await service.order(NODE_ID, SHOWN_BOOT_ID);

    node.board = buildBoardReport({ hostBootId: 'host-boot-2' });

    expect(await readLastReboot()).toMatchObject({
      outcome: NodeRebootOutcome.Rebooted,
      reason: null,
    });
  });

  it("says why the node refused, for this order's own answer only", async () => {
    const { service, node, rows, readLastReboot } = makeService();
    await service.order(NODE_ID, SHOWN_BOOT_ID);
    const refuse = (id: string) =>
      buildBoardReport({
        rebootAnswer: { id, accepted: false, reason: 'it started 40 s ago' },
      });

    node.board = refuse('an-earlier-order');
    expect((await readLastReboot())?.outcome).toBe(NodeRebootOutcome.Ordered);

    node.board = refuse(rows[0].id);
    expect(await readLastReboot()).toMatchObject({
      outcome: NodeRebootOutcome.Refused,
      reason: 'it started 40 s ago',
    });
  });

  it('stops waiting for a node that does not come back, tells the page once and lets it be ordered again', async () => {
    const { service, clock, changes, readLastReboot, sendReboot } = makeService(
      taldain({ lastSeenAt: new Date('2026-12-26T13:00:00Z') }),
    );
    await service.order(NODE_ID, SHOWN_BOOT_ID);
    changes.mockClear();

    service.announceUnansweredReboots();
    expect(changes).not.toHaveBeenCalled();

    clock.advanceSeconds(ANSWER_TIMEOUT_SECONDS);
    service.announceUnansweredReboots();
    service.announceUnansweredReboots();

    expect(changes).toHaveBeenCalledTimes(1);
    expect((await readLastReboot())?.outcome).toBe(NodeRebootOutcome.NoAnswer);
    await service.order(NODE_ID, SHOWN_BOOT_ID);
    expect(sendReboot).toHaveBeenCalledTimes(2);
  });
});
