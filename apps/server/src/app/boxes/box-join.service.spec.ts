import { HttpException, Logger } from '@nestjs/common';
import {
  ApiErrorCode,
  BoxKind,
  WaitingBoxState,
  type AddedBox,
} from '@tempestas/domain';
import { UnsettledBrokerLoginException } from '../broker-logins/broker-login-request.service';
import {
  CODE_LIFETIME_SECONDS,
  makeBoxesBench,
  MADE_PASSWORD,
  type BoxesBench,
} from './boxes.fixtures';

const BOX = 'bench-box';
const LOGGER_METHODS = ['log', 'warn', 'error', 'debug', 'verbose'] as const;

let bench: BoxesBench;
let logged: unknown[][];

beforeEach(() => {
  bench = makeBoxesBench();
  logged = [];
  for (const method of LOGGER_METHODS) {
    vi.spyOn(Logger.prototype, method).mockImplementation(
      (...parts: unknown[]) => {
        logged.push(parts);
      },
    );
  }
});

afterEach(() => vi.restoreAllMocks());

function addBox(): Promise<AddedBox> {
  return bench.boxes.add({ name: BOX, kind: BoxKind.Agent });
}

async function catchRefusal(action: Promise<unknown>) {
  try {
    await action;
  } catch (error: unknown) {
    if (error instanceof HttpException) {
      return {
        status: error.getStatus(),
        code: (error.getResponse() as { code: ApiErrorCode }).code,
      };
    }
    throw error;
  }
  throw new Error('Nothing was refused');
}

const CODE_REFUSED = { status: 403, code: ApiErrorCode.JoinCodeRefused };

describe('BoxJoinService', () => {
  it('hands the box its name, broker address and login for its code', async () => {
    const { code } = await addBox();

    await expect(bench.boxJoins.join(code)).resolves.toEqual({
      nodeId: BOX,
      kind: BoxKind.Agent,
      mqttUrl: 'mqtt://192.0.2.10:1883',
      nodeLogin: { username: BOX, password: MADE_PASSWORD },
    });
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
    await expect(bench.boxes.list()).resolves.toMatchObject([
      { name: BOX, state: WaitingBoxState.AwaitingHello },
    ]);
  });

  it('takes the code in lower case and without its dashes', async () => {
    const { code } = await addBox();
    await expect(
      bench.boxJoins.join(` ${code.toLowerCase().replace(/-/g, '')} `),
    ).resolves.toMatchObject({ nodeId: BOX });
  });

  it('takes a code once', async () => {
    const { code } = await addBox();
    await bench.boxJoins.join(code);
    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
  });

  it('gives one of two exchanges at once the login, and refuses the other', async () => {
    const { code } = await addBox();

    const outcomes = await Promise.allSettled([
      bench.boxJoins.join(code),
      bench.boxJoins.join(code),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
  });

  it('refuses an expired code, and the box leaves the list with no login', async () => {
    const { code } = await addBox();
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);

    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    await bench.waitingBoxes.sweep();
    expect(bench.store.rows).toEqual([]);
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.published.at(-1)).toEqual({ boxes: [] });
  });

  it('refuses a cancelled code and an unknown one alike', async () => {
    const { box, code } = await addBox();
    await bench.boxes.cancel(box.id);

    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    await expect(
      catchRefusal(bench.boxJoins.join('0000-0000')),
    ).resolves.toEqual(CODE_REFUSED);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('is refused on a follower, and the code is left alone', async () => {
    const { code } = await addBox();
    bench.hardware.isLeader = false;
    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual({
      status: 409,
      code: ApiErrorCode.ControllerIsFollower,
    });
    bench.hardware.isLeader = true;
    await expect(bench.boxJoins.join(code)).resolves.toBeDefined();
  });

  describe('when the helper gives no login', () => {
    it('leaves none behind, and the same code works on a retry', async () => {
      const { code } = await addBox();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      bench.brokerLogins.leavesLoginWhenItFails = true;

      await expect(
        catchRefusal(bench.boxJoins.join(code)),
      ).resolves.toMatchObject({ status: 503 });

      bench.brokerLogins.makeFailure = null;
      await expect(bench.boxJoins.join(code)).resolves.toMatchObject({
        nodeLogin: { password: MADE_PASSWORD },
      });
    });

    it.each(['cancel', 'expiry'])(
      'removes a login it may have left behind on %s',
      async (ending) => {
        const { box, code } = await addBox();
        bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
          'did not answer',
        );
        bench.brokerLogins.leavesLoginWhenItFails = true;
        await catchRefusal(bench.boxJoins.join(code));
        expect(bench.brokerLogins.held.size).toBe(1);

        if (ending === 'cancel') {
          await bench.boxes.cancel(box.id);
        } else {
          bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
          await bench.waitingBoxes.sweep();
        }

        expect(bench.brokerLogins.held.size).toBe(0);
        expect(bench.store.rows).toEqual([]);
      },
    );
  });

  describe('when a login no node uses was left under its name', () => {
    beforeEach(() => bench.brokerLogins.held.add(BOX));

    it('takes it over, so a box removed and added again can join', async () => {
      const { code } = await addBox();
      await expect(bench.boxJoins.join(code)).resolves.toMatchObject({
        nodeLogin: { username: BOX, password: MADE_PASSWORD },
      });
      expect(bench.brokerLogins.replaced).toEqual([BOX]);
    });

    it('takes it over the same way after an exchange that failed part-way', async () => {
      const { code } = await addBox();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      await catchRefusal(bench.boxJoins.join(code));
      bench.brokerLogins.makeFailure = null;

      await expect(bench.boxJoins.join(code)).resolves.toBeDefined();
      expect(bench.brokerLogins.replaced).toEqual([BOX]);
    });

    it('leaves it alone while the code is unused', async () => {
      const { box } = await addBox();
      await bench.boxes.cancel(box.id);
      expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
    });

    it('leaves one the helper will not replace, before and after cancelling', async () => {
      const { box, code } = await addBox();
      bench.brokerLogins.replaceRefusal = `${BOX} holds other roles`;

      await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual({
        status: 409,
        code: ApiErrorCode.BrokerLoginRefused,
      });
      await bench.boxes.cancel(box.id);

      expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
    });
  });

  it('removes the login and hands over nothing when the box is cancelled mid-exchange', async () => {
    const { box, code } = await addBox();
    bench.brokerLogins.beforeMaking = () => bench.boxes.cancel(box.id);

    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.store.rows).toEqual([]);
  });

  it('settles an exchange the server died in the middle of', async () => {
    const { code } = await addBox();
    bench.brokerLogins.held.add(BOX);
    bench.store.rows[0].codeUsedAt = bench.clock.now();

    await bench.boxJoins.onApplicationBootstrap();

    await expect(bench.boxJoins.join(code)).resolves.toMatchObject({
      nodeId: BOX,
    });
  });

  it('gives no login for a name a node has taken since', async () => {
    const { code } = await addBox();
    bench.store.nodeNames.add(BOX);
    await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual({
      status: 409,
      code: ApiErrorCode.BoxNameTaken,
    });
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('never touches the login of a node that has the name', async () => {
    const { code } = await addBox();
    bench.brokerLogins.held.add(BOX);
    bench.store.nodeNames.add(BOX);
    await catchRefusal(bench.boxJoins.join(code));
    expect(bench.brokerLogins.replaced).toEqual([]);
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
  });

  describe('when the owner confirmed it replaces a node', () => {
    beforeEach(() => {
      bench.store.nodeNames.add(BOX);
      bench.brokerLogins.held.add(BOX);
      bench.brokerLogins.held.add('other-box');
    });

    function addReplacement(): Promise<AddedBox> {
      return bench.boxes.add({
        name: BOX,
        kind: BoxKind.Agent,
        replacesNode: true,
      });
    }

    it('replaces that login only when the code is used, and no other', async () => {
      const { code } = await addReplacement();
      expect(bench.brokerLogins.replaced).toEqual([]);

      await expect(bench.boxJoins.join(code)).resolves.toMatchObject({
        nodeId: BOX,
        nodeLogin: { username: BOX, password: MADE_PASSWORD },
      });
      expect(bench.brokerLogins.replaced).toEqual([BOX]);
      expect(bench.brokerLogins.held).toEqual(new Set([BOX, 'other-box']));
    });

    it.each(['cancel', 'expiry'])(
      'leaves the old box its login on %s before the code is used',
      async (ending) => {
        const { box, code } = await addReplacement();
        if (ending === 'cancel') {
          await bench.boxes.cancel(box.id);
        } else {
          bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
          await bench.waitingBoxes.sweep();
        }

        await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
          CODE_REFUSED,
        );
        expect(bench.store.rows).toEqual([]);
        expect(bench.brokerLogins.replaced).toEqual([]);
        expect(bench.brokerLogins.held).toContain(BOX);
      },
    );

    it('leaves the old box its login when an exchange fails and is then cancelled', async () => {
      const { box, code } = await addReplacement();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      await catchRefusal(bench.boxJoins.join(code));
      await bench.boxes.cancel(box.id);
      expect(bench.brokerLogins.held).toContain(BOX);
      expect(bench.store.rows).toEqual([]);
    });

    it('removes the new login when it is cancelled before the new box says hello', async () => {
      const { box, code } = await addReplacement();
      await bench.boxJoins.join(code);
      await bench.boxes.cancel(box.id);
      expect(bench.brokerLogins.held).toEqual(new Set(['other-box']));
    });

    it('hands over nothing when it is cancelled mid-exchange', async () => {
      const { box, code } = await addReplacement();
      bench.brokerLogins.beforeMaking = () => bench.boxes.cancel(box.id);
      await expect(catchRefusal(bench.boxJoins.join(code))).resolves.toEqual(
        CODE_REFUSED,
      );
      expect(bench.brokerLogins.held).toEqual(new Set(['other-box']));
    });

    it('joins as a new box when the node was removed meanwhile', async () => {
      const { code } = await addReplacement();
      bench.store.nodeNames.delete(BOX);
      await expect(bench.boxJoins.join(code)).resolves.toMatchObject({
        nodeId: BOX,
      });
    });

    it('takes only a hello from after the login was made as the new box’s', async () => {
      const { code } = await addReplacement();
      bench.clock.advanceSeconds(5);
      await bench.boxJoins.join(code);
      const madeAt = bench.clock.now();
      const isJoiningAt = (offsetMilliseconds: number) =>
        bench.joinedBoxes.isJoining(
          BOX,
          new Date(madeAt.getTime() + offsetMilliseconds),
        );

      await expect(isJoiningAt(-1)).resolves.toBe(false);
      await expect(isJoiningAt(0)).resolves.toBe(false);
      await expect(isJoiningAt(1)).resolves.toBe(true);
    });
  });

  it('keeps the code and the password out of every log line, row and event', async () => {
    const { code } = await addBox();
    await bench.boxJoins.join(code);
    await catchRefusal(bench.boxJoins.join(code));
    await catchRefusal(bench.boxJoins.join('0000-0000'));

    const everythingKept = JSON.stringify([
      logged,
      bench.store.rows,
      bench.published,
      await bench.boxes.list(),
    ]);
    expect(logged.length).toBeGreaterThan(0);
    expect(bench.published.length).toBeGreaterThan(0);
    for (const secret of [code, code.replace(/-/g, ''), MADE_PASSWORD]) {
      expect(everythingKept).not.toContain(secret);
    }
  });
});
