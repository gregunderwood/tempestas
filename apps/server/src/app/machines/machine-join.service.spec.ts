import { HttpException, Logger } from '@nestjs/common';
import {
  ApiErrorCode,
  MachineKind,
  WaitingMachineState,
  type AddedMachine,
} from '@tempestas/domain';
import { UnsettledBrokerLoginException } from '../broker-logins/broker-login-request.service';
import {
  CODE_LIFETIME_SECONDS,
  makeMachinesBench,
  MADE_PASSWORD,
  type MachinesBench,
} from './machines.fixtures';

const MACHINE = 'bench-machine';
const LOGGER_METHODS = ['log', 'warn', 'error', 'debug', 'verbose'] as const;

let bench: MachinesBench;
let logged: unknown[][];

beforeEach(() => {
  bench = makeMachinesBench();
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

function addMachine(): Promise<AddedMachine> {
  return bench.machines.add({ name: MACHINE, kind: MachineKind.Agent });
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

describe('MachineJoinService', () => {
  it('hands the machine its name, broker address and login for its code', async () => {
    const { code } = await addMachine();

    await expect(bench.machineJoins.join(code)).resolves.toEqual({
      nodeId: MACHINE,
      kind: MachineKind.Agent,
      mqttUrl: 'mqtt://192.0.2.10:1883',
      nodeLogin: { username: MACHINE, password: MADE_PASSWORD },
    });
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
    await expect(bench.machines.list()).resolves.toMatchObject([
      { name: MACHINE, state: WaitingMachineState.AwaitingHello },
    ]);
  });

  it('takes the code in lower case and without its dashes', async () => {
    const { code } = await addMachine();
    await expect(
      bench.machineJoins.join(` ${code.toLowerCase().replace(/-/g, '')} `),
    ).resolves.toMatchObject({ nodeId: MACHINE });
  });

  it('takes a code once', async () => {
    const { code } = await addMachine();
    await bench.machineJoins.join(code);
    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
  });

  it('gives one of two exchanges at once the login, and refuses the other', async () => {
    const { code } = await addMachine();

    const outcomes = await Promise.allSettled([
      bench.machineJoins.join(code),
      bench.machineJoins.join(code),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
  });

  it('refuses an expired code, and the machine leaves the list with no login', async () => {
    const { code } = await addMachine();
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);

    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    await bench.waitingMachines.sweep();
    expect(bench.store.rows).toEqual([]);
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.published.at(-1)).toEqual({ machines: [] });
  });

  it('refuses a cancelled code and an unknown one alike', async () => {
    const { machine, code } = await addMachine();
    await bench.machines.cancel(machine.id);

    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    await expect(
      catchRefusal(bench.machineJoins.join('0000-0000')),
    ).resolves.toEqual(CODE_REFUSED);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('is refused on a follower, and the code is left alone', async () => {
    const { code } = await addMachine();
    bench.hardware.isLeader = false;
    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual({
      status: 409,
      code: ApiErrorCode.ControllerIsFollower,
    });
    bench.hardware.isLeader = true;
    await expect(bench.machineJoins.join(code)).resolves.toBeDefined();
  });

  describe('when the helper gives no login', () => {
    it('leaves none behind, and the same code works on a retry', async () => {
      const { code } = await addMachine();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      bench.brokerLogins.leavesLoginWhenItFails = true;

      await expect(
        catchRefusal(bench.machineJoins.join(code)),
      ).resolves.toMatchObject({ status: 503 });

      bench.brokerLogins.makeFailure = null;
      await expect(bench.machineJoins.join(code)).resolves.toMatchObject({
        nodeLogin: { password: MADE_PASSWORD },
      });
    });

    it.each(['cancel', 'expiry'])(
      'removes a login it may have left behind on %s',
      async (ending) => {
        const { machine, code } = await addMachine();
        bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
          'did not answer',
        );
        bench.brokerLogins.leavesLoginWhenItFails = true;
        await catchRefusal(bench.machineJoins.join(code));
        expect(bench.brokerLogins.held.size).toBe(1);

        if (ending === 'cancel') {
          await bench.machines.cancel(machine.id);
        } else {
          bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
          await bench.waitingMachines.sweep();
        }

        expect(bench.brokerLogins.held.size).toBe(0);
        expect(bench.store.rows).toEqual([]);
      },
    );
  });

  describe('when a login no node uses was left under its name', () => {
    beforeEach(() => bench.brokerLogins.held.add(MACHINE));

    it('takes it over, so a machine removed and added again can join', async () => {
      const { code } = await addMachine();
      await expect(bench.machineJoins.join(code)).resolves.toMatchObject({
        nodeLogin: { username: MACHINE, password: MADE_PASSWORD },
      });
      expect(bench.brokerLogins.replaced).toEqual([MACHINE]);
    });

    it('takes it over the same way after an exchange that failed part-way', async () => {
      const { code } = await addMachine();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      await catchRefusal(bench.machineJoins.join(code));
      bench.brokerLogins.makeFailure = null;

      await expect(bench.machineJoins.join(code)).resolves.toBeDefined();
      expect(bench.brokerLogins.replaced).toEqual([MACHINE]);
    });

    it('leaves it alone while the code is unused', async () => {
      const { machine } = await addMachine();
      await bench.machines.cancel(machine.id);
      expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
    });

    it('leaves one the helper will not replace, before and after cancelling', async () => {
      const { machine, code } = await addMachine();
      bench.brokerLogins.replaceRefusal = `${MACHINE} holds other roles`;

      await expect(
        catchRefusal(bench.machineJoins.join(code)),
      ).resolves.toEqual({
        status: 409,
        code: ApiErrorCode.BrokerLoginRefused,
      });
      await bench.machines.cancel(machine.id);

      expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
    });
  });

  it('removes the login and hands over nothing when the machine is cancelled mid-exchange', async () => {
    const { machine, code } = await addMachine();
    bench.brokerLogins.beforeMaking = () => bench.machines.cancel(machine.id);

    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual(
      CODE_REFUSED,
    );
    expect(bench.brokerLogins.held.size).toBe(0);
    expect(bench.store.rows).toEqual([]);
  });

  it('settles an exchange the server died in the middle of', async () => {
    const { code } = await addMachine();
    bench.brokerLogins.held.add(MACHINE);
    bench.store.rows[0].codeUsedAt = bench.clock.now();

    await bench.machineJoins.onApplicationBootstrap();

    await expect(bench.machineJoins.join(code)).resolves.toMatchObject({
      nodeId: MACHINE,
    });
  });

  it('gives no login for a name a node has taken since', async () => {
    const { code } = await addMachine();
    bench.store.nodeNames.add(MACHINE);
    await expect(catchRefusal(bench.machineJoins.join(code))).resolves.toEqual({
      status: 409,
      code: ApiErrorCode.MachineNameTaken,
    });
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('never touches the login of a node that has the name', async () => {
    const { code } = await addMachine();
    bench.brokerLogins.held.add(MACHINE);
    bench.store.nodeNames.add(MACHINE);
    await catchRefusal(bench.machineJoins.join(code));
    expect(bench.brokerLogins.replaced).toEqual([]);
    expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
  });

  describe('when the owner confirmed it replaces a node', () => {
    beforeEach(() => {
      bench.store.nodeNames.add(MACHINE);
      bench.brokerLogins.held.add(MACHINE);
      bench.brokerLogins.held.add('other-machine');
    });

    function addReplacement(): Promise<AddedMachine> {
      return bench.machines.add({
        name: MACHINE,
        kind: MachineKind.Agent,
        replacesNode: true,
      });
    }

    it('replaces that login only when the code is used, and no other', async () => {
      const { code } = await addReplacement();
      expect(bench.brokerLogins.replaced).toEqual([]);

      await expect(bench.machineJoins.join(code)).resolves.toMatchObject({
        nodeId: MACHINE,
        nodeLogin: { username: MACHINE, password: MADE_PASSWORD },
      });
      expect(bench.brokerLogins.replaced).toEqual([MACHINE]);
      expect(bench.brokerLogins.held).toEqual(
        new Set([MACHINE, 'other-machine']),
      );
    });

    it.each(['cancel', 'expiry'])(
      'leaves the old machine its login on %s before the code is used',
      async (ending) => {
        const { machine, code } = await addReplacement();
        if (ending === 'cancel') {
          await bench.machines.cancel(machine.id);
        } else {
          bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
          await bench.waitingMachines.sweep();
        }

        await expect(
          catchRefusal(bench.machineJoins.join(code)),
        ).resolves.toEqual(CODE_REFUSED);
        expect(bench.store.rows).toEqual([]);
        expect(bench.brokerLogins.replaced).toEqual([]);
        expect(bench.brokerLogins.held).toContain(MACHINE);
      },
    );

    it('leaves the old machine its login when an exchange fails and is then cancelled', async () => {
      const { machine, code } = await addReplacement();
      bench.brokerLogins.makeFailure = new UnsettledBrokerLoginException(
        'did not answer',
      );
      await catchRefusal(bench.machineJoins.join(code));
      await bench.machines.cancel(machine.id);
      expect(bench.brokerLogins.held).toContain(MACHINE);
      expect(bench.store.rows).toEqual([]);
    });

    it('removes the new login when it is cancelled before the new machine says hello', async () => {
      const { machine, code } = await addReplacement();
      await bench.machineJoins.join(code);
      await bench.machines.cancel(machine.id);
      expect(bench.brokerLogins.held).toEqual(new Set(['other-machine']));
    });

    it('hands over nothing when it is cancelled mid-exchange', async () => {
      const { machine, code } = await addReplacement();
      bench.brokerLogins.beforeMaking = () => bench.machines.cancel(machine.id);
      await expect(
        catchRefusal(bench.machineJoins.join(code)),
      ).resolves.toEqual(CODE_REFUSED);
      expect(bench.brokerLogins.held).toEqual(new Set(['other-machine']));
    });

    it('joins as a new machine when the node was removed meanwhile', async () => {
      const { code } = await addReplacement();
      bench.store.nodeNames.delete(MACHINE);
      await expect(bench.machineJoins.join(code)).resolves.toMatchObject({
        nodeId: MACHINE,
      });
    });

    it('takes only a hello from after the login was made as the new machine’s', async () => {
      const { code } = await addReplacement();
      bench.clock.advanceSeconds(5);
      await bench.machineJoins.join(code);
      const madeAt = bench.clock.now();
      const isJoiningAt = (offsetMilliseconds: number) =>
        bench.joinedMachines.isJoining(
          MACHINE,
          new Date(madeAt.getTime() + offsetMilliseconds),
        );

      await expect(isJoiningAt(-1)).resolves.toBe(false);
      await expect(isJoiningAt(0)).resolves.toBe(false);
      await expect(isJoiningAt(1)).resolves.toBe(true);
    });
  });

  it('keeps the code and the password out of every log line, row and event', async () => {
    const { code } = await addMachine();
    await bench.machineJoins.join(code);
    await catchRefusal(bench.machineJoins.join(code));
    await catchRefusal(bench.machineJoins.join('0000-0000'));

    const everythingKept = JSON.stringify([
      logged,
      bench.store.rows,
      bench.published,
      await bench.machines.list(),
    ]);
    expect(logged.length).toBeGreaterThan(0);
    expect(bench.published.length).toBeGreaterThan(0);
    for (const secret of [code, code.replace(/-/g, ''), MADE_PASSWORD]) {
      expect(everythingKept).not.toContain(secret);
    }
  });
});
