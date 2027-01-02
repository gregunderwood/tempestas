import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { MachineKind, WaitingMachineState } from '@tempestas/domain';
import {
  ADDED_AT,
  CODE_LIFETIME_SECONDS,
  makeMachinesBench,
  restartServer,
  UNUSED_LOGIN_LIFETIME_SECONDS,
  type MachinesBench,
} from './machines.fixtures';
import { HELLO_WAIT_AFTER_START_MILLISECONDS } from './waiting-machines';

const MACHINE = 'bench-machine';
const HELLO_WAIT_SECONDS = HELLO_WAIT_AFTER_START_MILLISECONDS / 1000;

let bench: MachinesBench;

beforeEach(() => {
  bench = makeMachinesBench();
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => vi.restoreAllMocks());

async function addAndUseCode(replacesNode = false): Promise<void> {
  const { code } = await bench.machines.add({
    name: MACHINE,
    kind: MachineKind.Agent,
    replacesNode,
  });
  await bench.machineJoins.join(code);
}

async function haveNodeWithLogin(): Promise<void> {
  bench.store.nodeNames.add(MACHINE);
  bench.brokerLogins.held.add(MACHINE);
}

async function sweepAfter(seconds: number): Promise<void> {
  bench.clock.advanceSeconds(seconds);
  await bench.waitingMachines.sweep();
}

describe('a login no machine connects with', () => {
  it('is removed once its time from the code’s use is up, and not a second before', async () => {
    await addAndUseCode();
    await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS - 1);
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));

    await sweepAfter(1);
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.store.rows).toEqual([]);
    expect(bench.published.at(-1)).toEqual({ machines: [] });
  });

  it('is counted from the code’s use, not from when the machine was added', async () => {
    const { code } = await bench.machines.add({
      name: MACHINE,
      kind: MachineKind.Agent,
    });
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS - 1);
    await bench.machineJoins.join(code);
    await sweepAfter(1);
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
  });

  it('says in the list when it goes', async () => {
    bench.clock.advanceSeconds(60);
    await addAndUseCode();
    const usedAt = new Date(ADDED_AT.getTime() + 60_000);
    await expect(bench.machines.list()).resolves.toMatchObject([
      {
        state: WaitingMachineState.AwaitingHello,
        codeUsedAt: usedAt.toISOString(),
        expiresAt: new Date(
          usedAt.getTime() + UNUSED_LOGIN_LIFETIME_SECONDS * 1000,
        ).toISOString(),
      },
    ]);
  });

  it('is removed after a server restart too, once a connected machine has had time to say hello', async () => {
    await addAndUseCode();
    bench.clock.advanceSeconds(UNUSED_LOGIN_LIFETIME_SECONDS * 2);
    bench = restartServer(bench);

    await sweepAfter(HELLO_WAIT_SECONDS - 1);
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));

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
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
  });
});

describe('a login a machine connected with', () => {
  it.each([false, true])(
    'is never removed once it said hello (replacing a node: %s)',
    async (replacesNode) => {
      if (replacesNode) await haveNodeWithLogin();
      await addAndUseCode(replacesNode);
      bench.store.nodeNames.add(MACHINE);
      await bench.joinedMachines.finishJoining(MACHINE);

      await sweepAfter(UNUSED_LOGIN_LIFETIME_SECONDS * 2);

      expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
    },
  );
});
