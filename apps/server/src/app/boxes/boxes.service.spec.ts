import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ApiErrorCode, BoxKind, WaitingBoxState } from '@tempestas/domain';
import { readShortHostName } from '@tempestas/box-upgrade';
import {
  ADDED_AT,
  CODE_LIFETIME_SECONDS,
  JOIN_URL,
  makeBoxesBench,
  type BoxesBench,
} from './boxes.fixtures';

const BOX = 'bench-box';
const AGENT_BOX = { name: BOX, kind: BoxKind.Agent };
const NOT_SERVED = 'nothing to paste';

let bench: BoxesBench;

beforeEach(() => {
  bench = makeBoxesBench();
});

function refusal(code: ApiErrorCode) {
  return { response: expect.objectContaining({ code }) };
}

function isJoiningNow(): Promise<boolean> {
  return bench.joinedBoxes.isJoining(BOX, bench.clock.now());
}

describe('BoxesService', () => {
  it('adds a box with a one-time command, and publishes the list without the code', async () => {
    const { box, code, command } = await bench.boxes.add(AGENT_BOX);

    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect(command).toBe(`curl -fsS ${JOIN_URL} | sudo sh -s -- ${code}`);
    expect(box).toMatchObject({
      name: BOX,
      kind: BoxKind.Agent,
      state: WaitingBoxState.AwaitingCommand,
      createdAt: ADDED_AT.toISOString(),
      expiresAt: '2026-12-27T12:15:00.000Z',
    });
    expect(bench.published).toEqual([{ boxes: [box] }]);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it.each([
    ['a name the broker would not take', { ...AGENT_BOX, name: 'Bench Box' }],
    ['one of the system’s own names', { ...AGENT_BOX, name: 'tempestas-x' }],
  ])('refuses %s', async (_reason, box) => {
    await expect(bench.boxes.add(box)).rejects.toMatchObject(
      refusal(ApiErrorCode.ValidationFailed),
    );
  });

  it.each([BoxKind.Pico, BoxKind.AgentAndWebApp])(
    'refuses a %s, which the join command cannot finish',
    async (kind) => {
      await expect(bench.boxes.add({ name: BOX, kind })).rejects.toMatchObject(
        refusal(ApiErrorCode.BoxKindUnavailable),
      );
    },
  );

  it('refuses a name a node has', async () => {
    bench.store.nodeNames.add(BOX);
    await expect(bench.boxes.add(AGENT_BOX)).rejects.toMatchObject(
      refusal(ApiErrorCode.BoxNameTaken),
    );
  });

  it('refuses the leader’s own box, replaced or new', async () => {
    const ownBox = { ...AGENT_BOX, name: readShortHostName() };
    await expect(bench.boxes.add(ownBox)).rejects.toMatchObject(
      refusal(ApiErrorCode.LeadersOwnBox),
    );
    bench.store.nodeNames.add(ownBox.name);
    await expect(
      bench.boxes.add({ ...ownBox, replacesNode: true }),
    ).rejects.toMatchObject(refusal(ApiErrorCode.LeadersOwnBox));
  });

  it('adds a box under a node’s name once its replacement is confirmed', async () => {
    bench.store.nodeNames.add(BOX);
    const { box } = await bench.boxes.add({ ...AGENT_BOX, replacesNode: true });
    expect(box).toMatchObject({ name: BOX, replacesNode: true });
    await bench.waitingBoxes.sweep();
    await expect(bench.boxes.list()).resolves.toEqual([box]);
  });

  it('refuses to replace a node that is not there', async () => {
    await expect(
      bench.boxes.add({ ...AGENT_BOX, replacesNode: true }),
    ).rejects.toMatchObject(refusal(ApiErrorCode.NoNodeToReplace));
  });

  it('refuses a name already waiting until its code expires', async () => {
    await bench.boxes.add(AGENT_BOX);
    await expect(bench.boxes.add(AGENT_BOX)).rejects.toMatchObject(
      refusal(ApiErrorCode.BoxAlreadyWaiting),
    );
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);
    await expect(bench.boxes.add(AGENT_BOX)).resolves.toBeDefined();
  });

  it('makes no code when the mirror does not serve the join command', async () => {
    bench.joinCommand.current = { isServed: false, reason: NOT_SERVED };
    await expect(bench.boxes.add(AGENT_BOX)).rejects.toMatchObject(
      refusal(ApiErrorCode.JoinCommandNotServed),
    );
    expect(bench.store.rows).toEqual([]);
  });

  it('is refused on a follower', async () => {
    const { box } = await bench.boxes.add(AGENT_BOX);
    bench.hardware.isLeader = false;
    for (const action of [
      bench.boxes.add({ ...AGENT_BOX, name: 'other-box' }),
      bench.boxes.cancel(box.id),
    ]) {
      await expect(action).rejects.toMatchObject(
        refusal(ApiErrorCode.ControllerIsFollower),
      );
    }
  });

  it('offers an agent only when the join command is served, and says why for the rest', async () => {
    const findReason = async (kind: BoxKind) =>
      (await bench.boxes.listKinds()).find((offer) => offer.kind === kind)
        ?.unavailableReason;

    await expect(findReason(BoxKind.Agent)).resolves.toBeNull();
    await expect(findReason(BoxKind.Pico)).resolves.toContain('USB');
    await expect(findReason(BoxKind.AgentAndWebApp)).resolves.toContain(
      'Not ready yet',
    );

    bench.joinCommand.current = { isServed: false, reason: NOT_SERVED };
    await expect(findReason(BoxKind.Agent)).resolves.toBe(NOT_SERVED);
  });

  describe('cancelling', () => {
    it('answers 404 for a box that is not waiting', async () => {
      await expect(
        bench.boxes.cancel('00000000-0000-4000-8000-000000000000'),
      ).rejects.toMatchObject(refusal(ApiErrorCode.NotFound));
    });

    it('removes the login of a box that used its code and never said hello', async () => {
      const { box, code } = await bench.boxes.add(AGENT_BOX);
      await bench.boxJoins.join(code);
      expect(await bench.boxes.list()).toHaveLength(1);

      await bench.boxes.cancel(box.id);

      expect(bench.brokerLogins.held.size).toBe(0);
      expect(await bench.boxes.list()).toEqual([]);
    });

    it('never cuts off a node that has already said hello', async () => {
      const { box, code } = await bench.boxes.add(AGENT_BOX);
      await bench.boxJoins.join(code);
      bench.store.nodeNames.add(BOX);

      await bench.boxes.cancel(box.id);

      expect(bench.brokerLogins.held).toEqual(new Set([BOX]));
      expect(bench.store.rows).toEqual([]);
    });

    it('keeps the box listed while its login cannot be removed', async () => {
      const { box, code } = await bench.boxes.add(AGENT_BOX);
      await bench.boxJoins.join(code);
      bench.brokerLogins.removeFailure = new ServiceUnavailableException();

      await expect(bench.boxes.cancel(box.id)).rejects.toThrow();

      expect(await bench.boxes.list()).toHaveLength(1);
    });
  });

  it('tidies the other boxes when one login cannot be removed, and warns once', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await bench.boxes.add(AGENT_BOX);
    await bench.boxes.add({ ...AGENT_BOX, name: 'later-box' });
    bench.store.rows[0].isLoginUnsettled = true;
    bench.brokerLogins.removeFailure = new ServiceUnavailableException();
    bench.clock.advanceSeconds(CODE_LIFETIME_SECONDS);

    await bench.waitingBoxes.sweep();
    await bench.waitingBoxes.sweep();

    expect(bench.store.rows.map((row) => row.name)).toEqual([BOX]);
    expect(warn).toHaveBeenCalledTimes(1);

    bench.brokerLogins.removeFailure = null;
    await bench.waitingBoxes.sweep();
    expect(bench.store.rows).toEqual([]);
    warn.mockRestore();
  });

  it('forgets a joined box, and tells every viewer', async () => {
    const { code } = await bench.boxes.add(AGENT_BOX);
    await expect(isJoiningNow()).resolves.toBe(false);
    await bench.boxJoins.join(code);
    bench.clock.advanceSeconds(1);
    await expect(isJoiningNow()).resolves.toBe(true);

    await bench.joinedBoxes.finishJoining(BOX);

    expect(bench.published.at(-1)).toEqual({ boxes: [] });
  });
});
