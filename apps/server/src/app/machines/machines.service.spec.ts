import { Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiErrorCode,
  MachineKind,
  WaitingMachineState,
} from '@tempestas/domain';
import { readShortHostName } from '@tempestas/machine-upgrade';
import {
  ADDED_AT,
  CODE_LIFETIME_SECONDS,
  JOIN_URL,
  makeMachinesBench,
  type MachinesBench,
} from './machines.fixtures';

const MACHINE = 'bench-machine';
const AGENT_MACHINE = { name: MACHINE, kind: MachineKind.Agent };
const NOT_SERVED = 'nothing to paste';

let bench: MachinesBench;

beforeEach(() => {
  bench = makeMachinesBench();
});

function refusal(code: ApiErrorCode) {
  return { response: expect.objectContaining({ code }) };
}

function isJoiningNow(): Promise<boolean> {
  return bench.joinedMachines.isJoining(MACHINE, bench.clock.now());
}

describe('MachinesService', () => {
  it('adds a machine with a one-time command, and publishes the list without the code', async () => {
    const { machine, code, command } = await bench.machines.add(AGENT_MACHINE);

    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect(command).toBe(`curl -fsS ${JOIN_URL} | sudo sh -s -- ${code}`);
    expect(machine).toMatchObject({
      name: MACHINE,
      kind: MachineKind.Agent,
      state: WaitingMachineState.AwaitingCommand,
      createdAt: ADDED_AT.toISOString(),
      expiresAt: '2026-12-27T12:15:00.000Z',
    });
    expect(bench.published).toEqual([{ machines: [machine] }]);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it.each([
    [
      'a name the broker would not take',
      { ...AGENT_MACHINE, name: 'Bench Machine' },
    ],
    [
      'one of the system’s own names',
      { ...AGENT_MACHINE, name: 'tempestas-x' },
    ],
  ])('refuses %s', async (_reason, machine) => {
    await expect(bench.machines.add(machine)).rejects.toMatchObject(
      refusal(ApiErrorCode.ValidationFailed),
    );
  });

  it.each([MachineKind.Pico, MachineKind.AgentAndWebApp])(
    'refuses a %s, which the join command cannot finish',
    async (kind) => {
      await expect(
        bench.machines.add({ name: MACHINE, kind }),
      ).rejects.toMatchObject(refusal(ApiErrorCode.MachineKindUnavailable));
    },
  );

  it('refuses a name a node has', async () => {
    bench.store.nodeNames.add(MACHINE);
    await expect(bench.machines.add(AGENT_MACHINE)).rejects.toMatchObject(
      refusal(ApiErrorCode.MachineNameTaken),
    );
  });

  it('refuses the leader’s own machine, replaced or new', async () => {
    const ownMachine = { ...AGENT_MACHINE, name: readShortHostName() };
    await expect(bench.machines.add(ownMachine)).rejects.toMatchObject(
      refusal(ApiErrorCode.LeadersOwnMachine),
    );
    bench.store.nodeNames.add(ownMachine.name);
    await expect(
      bench.machines.add({ ...ownMachine, replacesNode: true }),
    ).rejects.toMatchObject(refusal(ApiErrorCode.LeadersOwnMachine));
  });

  it('adds a machine under a node’s name once its replacement is confirmed', async () => {
    bench.store.nodeNames.add(MACHINE);
    const { machine } = await bench.machines.add({
      ...AGENT_MACHINE,
      replacesNode: true,
    });
    expect(machine).toMatchObject({ name: MACHINE, replacesNode: true });
    await bench.waitingMachines.sweep();
    await expect(bench.machines.list()).resolves.toEqual([machine]);
  });

  it('refuses to replace a node that is not there', async () => {
    await expect(
      bench.machines.add({ ...AGENT_MACHINE, replacesNode: true }),
    ).rejects.toMatchObject(refusal(ApiErrorCode.NoNodeToReplace));
  });

  it('refuses a name already waiting until its code expires', async () => {
    await bench.machines.add(AGENT_MACHINE);
    await expect(bench.machines.add(AGENT_MACHINE)).rejects.toMatchObject(
      refusal(ApiErrorCode.MachineAlreadyWaiting),
    );
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
    await expect(bench.machines.add(AGENT_MACHINE)).resolves.toBeDefined();
  });

  it('makes no code when the mirror does not serve the join command', async () => {
    bench.joinCommand.current = { isServed: false, reason: NOT_SERVED };
    await expect(bench.machines.add(AGENT_MACHINE)).rejects.toMatchObject(
      refusal(ApiErrorCode.JoinCommandNotServed),
    );
    expect(bench.store.rows).toEqual([]);
  });

  it('is refused on a follower', async () => {
    const { machine } = await bench.machines.add(AGENT_MACHINE);
    bench.hardware.isLeader = false;
    for (const action of [
      bench.machines.add({ ...AGENT_MACHINE, name: 'other-machine' }),
      bench.machines.cancel(machine.id),
    ]) {
      await expect(action).rejects.toMatchObject(
        refusal(ApiErrorCode.ControllerIsFollower),
      );
    }
  });

  it('offers an agent only when the join command is served, and says why for the rest', async () => {
    const findReason = async (kind: MachineKind) =>
      (await bench.machines.listKinds()).find((offer) => offer.kind === kind)
        ?.unavailableReason;

    await expect(findReason(MachineKind.Agent)).resolves.toBeNull();
    await expect(findReason(MachineKind.Pico)).resolves.toContain('USB');
    await expect(findReason(MachineKind.AgentAndWebApp)).resolves.toContain(
      'Not ready yet',
    );

    bench.joinCommand.current = { isServed: false, reason: NOT_SERVED };
    await expect(findReason(MachineKind.Agent)).resolves.toBe(NOT_SERVED);
  });

  describe('cancelling', () => {
    it('answers 404 for a machine that is not waiting', async () => {
      await expect(
        bench.machines.cancel('00000000-0000-4000-8000-000000000000'),
      ).rejects.toMatchObject(refusal(ApiErrorCode.NotFound));
    });

    it('removes the login of a machine that used its code and never said hello', async () => {
      const { machine, code } = await bench.machines.add(AGENT_MACHINE);
      await bench.machineJoins.join(code);
      expect(await bench.machines.list()).toHaveLength(1);

      await bench.machines.cancel(machine.id);

      expect(bench.brokerLogins.held.size).toBe(0);
      expect(await bench.machines.list()).toEqual([]);
    });

    it('never cuts off a node that has already said hello', async () => {
      const { machine, code } = await bench.machines.add(AGENT_MACHINE);
      await bench.machineJoins.join(code);
      bench.store.nodeNames.add(MACHINE);

      await bench.machines.cancel(machine.id);

      expect(bench.brokerLogins.held).toEqual(new Set([MACHINE]));
      expect(bench.store.rows).toEqual([]);
    });

    it('keeps the machine listed while its login cannot be removed', async () => {
      const { machine, code } = await bench.machines.add(AGENT_MACHINE);
      await bench.machineJoins.join(code);
      bench.brokerLogins.removeFailure = new ServiceUnavailableException();

      await expect(bench.machines.cancel(machine.id)).rejects.toThrow();

      expect(await bench.machines.list()).toHaveLength(1);
    });
  });

  it('tidies the other machines when one login cannot be removed, and warns once', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await bench.machines.add(AGENT_MACHINE);
    await bench.machines.add({ ...AGENT_MACHINE, name: 'later-machine' });
    bench.store.rows[0].isLoginUnsettled = true;
    bench.brokerLogins.removeFailure = new ServiceUnavailableException();
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);

    await bench.waitingMachines.sweep();
    await bench.waitingMachines.sweep();

    expect(bench.store.rows.map((row) => row.name)).toEqual([MACHINE]);
    expect(warn).toHaveBeenCalledTimes(1);

    bench.brokerLogins.removeFailure = null;
    await bench.waitingMachines.sweep();
    expect(bench.store.rows).toEqual([]);
    warn.mockRestore();
  });

  it('forgets a joined machine, and tells every viewer', async () => {
    const { code } = await bench.machines.add(AGENT_MACHINE);
    await expect(isJoiningNow()).resolves.toBe(false);
    await bench.machineJoins.join(code);
    bench.clock.advanceSeconds(1);
    await expect(isJoiningNow()).resolves.toBe(true);

    await bench.joinedMachines.finishJoining(MACHINE);

    expect(bench.published.at(-1)).toEqual({ machines: [] });
  });
});
