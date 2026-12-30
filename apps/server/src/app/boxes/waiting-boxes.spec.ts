import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { BoxKind, WaitingBoxState } from '@tempestas/domain';
import {
  ADDED_AT,
  CODE_LIFETIME_SECONDS,
  makeBoxesBench,
  restartServer,
  UNUSED_LOGIN_LIFETIME_SECONDS,
  type BoxesBench,
} from './boxes.fixtures';
import { HELLO_WAIT_AFTER_START_MILLISECONDS } from './waiting-boxes';

const BOX = 'bench-box';
const HELLO_WAIT_SECONDS = HELLO_WAIT_AFTER_START_MILLISECONDS / 1000;

let bench: BoxesBench;

beforeEach(() => {
  bench = makeBoxesBench();
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

async function addAndUseCode(replacesNode = false): Promise<void> {
  const { code } = await bench.boxes.add({
    name: BOX,
    kind: BoxKind.Agent,
    replacesNode,
  });
  await bench.boxJoins.join(code);
}

async function haveNodeWithLogin(): Promise<void> {
  bench.store.nodeNames.add(BOX);
  bench.brokerLogins.held.add(BOX);
}

async function sweepAfter(seconds: number): Promise<void> {
  bench.clock.advanceSeconds(seconds);
  await bench.waitingBoxes.sweep();
}

describe('a login no box connects with', () => {
  it('is removed once its time from the code’s use is up, and not a second before', async () => {
    await addAndUseCode();
    await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS - 1);
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));

    await sweepAfter(1);
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.store.rows).toEqual([]);
    expect(bench.published.at(-1)).toEqual({ boxes: [] });
  });

  it('is counted from the code’s use, not from when the box was added', async () => {
    const { code } = await bench.boxes.add({ name: BOX, kind: BoxKind.Agent });
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS - 1);
    await bench.boxJoins.join(code);
    await sweepAfter(1);
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
  });

  it('says in the list when it goes', async () => {
    bench.clock.advanceSeconds(60);
    await addAndUseCode();
    const usedAt = new Date(ADDED_AT.getTime() + 60_000);
    await expect(bench.boxes.list()).resolves.toMatchObject([
      {
        state: WaitingBoxState.AwaitingHello,
        codeUsedAt: usedAt.toISOString(),
        expiresAt: new Date(
          usedAt.getTime() + UNUSED_LOGIN_LIFETIME_SECONDS * 1000,
        ).toISOString(),
      },
    ]);
  });

  it('is removed after a server restart too, once a connected box has had time to say hello', async () => {
    await addAndUseCode();
    bench.clock.advanceSeconds(UNUSED_LOGIN_LIFETIME_SECONDS * 2);
    bench = restartServer(bench);

    await sweepAfter(HELLO_WAIT_SECONDS - 1);
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));

    await sweepAfter(1);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('is tried again when the helper cannot remove it', async () => {
    await addAndUseCode();
    bench.brokerLogins.removeFailure = new ServiceUnavailableException();
    await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS);
    expect(bench.store.rows).toHaveLength(1);

    bench.brokerLogins.removeFailure = null;
    await sweepAfter(5);
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.store.rows).toEqual([]);
  });

  it('is removed for a replaced node too, whose name can then be replaced again', async () => {
    await haveNodeWithLogin();
    await addAndUseCode(true);
    await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS);
    expect(bench.brokerLogins.held.size).toBe(0);

    await addAndUseCode(true);
    expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
  });
});

describe('a login a box connected with', () => {
  it.each([false, true])(
    'is never removed once it said hello (replacing a node: %s)',
    async (replacesNode) => {
      if (replacesNode) await haveNodeWithLogin();
      await addAndUseCode(replacesNode);
      bench.store.nodeNames.add(BOX);
      await bench.joinedBoxes.finishJoining(BOX);

      await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS * 2);

      expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
    },
  );
});
