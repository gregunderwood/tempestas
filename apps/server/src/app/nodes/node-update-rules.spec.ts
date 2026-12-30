import {
  AgentApp,
  ApiErrorCode,
  NodeStatus,
  NodeUpdateOutcome,
  UpdateState,
} from '@tempestas/domain';
import type { UpdateStatusReport } from '../hardware/hardware.service';
import type { NodeEntity, NodeUpdateEntity } from './models';
import {
  applyUpdateStatus,
  findRollBackVersion,
  findUpdateRefusal,
  isNewsAbout,
  isStalled,
  readReleasesAddress,
  SILENCE_LIMIT_MS,
  timeOut,
  type UpdateConditions,
} from './node-update-rules';

const STARTED_AT = new Date('2026-11-24T12:00:00Z');
const LATER = new Date('2026-11-24T12:01:00Z');

const READY: UpdateConditions = {
  updateSourceProblem: null,
  isLeader: true,
  updateInProgress: null,
};

function node(overrides: Partial<NodeEntity> = {}): NodeEntity {
  return {
    id: 'node-uuid',
    slug: 'patji',
    status: NodeStatus.Admitted,
    online: true,
    agentName: AgentApp.Linux,
    agentVersion: '1.1.1',
    ...overrides,
  } as NodeEntity;
}

function update(overrides: Partial<NodeUpdateEntity> = {}): NodeUpdateEntity {
  return {
    id: 'update-1',
    nodeId: 'node-uuid',
    app: AgentApp.Linux,
    fromVersion: '1.1.0',
    toVersion: '1.1.1',
    isRollBack: false,
    lastState: null,
    outcome: NodeUpdateOutcome.InProgress,
    reason: null,
    startedAt: STARTED_AT,
    lastHeardAt: STARTED_AT,
    finishedAt: null,
    ...overrides,
  } as NodeUpdateEntity;
}

function status(
  state: UpdateState,
  reason: string | null = null,
): UpdateStatusReport {
  return { nodeId: 'patji', id: 'update-1', state, reason };
}

function candidate(overrides: Partial<NodeEntity> = {}, isOnline = true) {
  return { node: node(overrides), isOnline };
}

describe('findUpdateRefusal', () => {
  it('allows an admitted, online node when nothing else is updating', () => {
    expect(findUpdateRefusal(candidate(), READY)).toBeNull();
  });

  it.each([
    [
      'a releases address problem',
      candidate(),
      { ...READY, updateSourceProblem: 'Set AGENT_RELEASES_URL' },
      ApiErrorCode.UpdatesNotConfigured,
    ],
    [
      'a follower',
      candidate(),
      { ...READY, isLeader: false },
      ApiErrorCode.ControllerIsFollower,
    ],
    [
      'a pending node',
      candidate({ status: NodeStatus.Pending }),
      READY,
      ApiErrorCode.NodeNotAdmitted,
    ],
    [
      'a node the page shows as offline, even with its stored flag still online',
      candidate({ online: true }, false),
      READY,
      ApiErrorCode.NodeOffline,
    ],
    [
      'another node updating',
      candidate(),
      { ...READY, updateInProgress: { nodeSlug: 'elantris' } },
      ApiErrorCode.UpdateInProgress,
    ],
  ])('refuses %s', (_case, refused, conditions, code) => {
    expect(findUpdateRefusal(refused, conditions)?.code).toBe(code);
  });

  it('names the node that is updating', () => {
    expect(
      findUpdateRefusal(candidate(), {
        ...READY,
        updateInProgress: { nodeSlug: 'elantris' },
      })?.message,
    ).toContain('"elantris" is updating');
  });
});

describe('readReleasesAddress', () => {
  it('keeps an http address, without its trailing slash', () => {
    expect(readReleasesAddress(' http://192.168.2.70:7000/ ')).toEqual({
      url: 'http://192.168.2.70:7000',
    });
  });

  it('asks for the setting when it is empty', () => {
    expect(readReleasesAddress('')).toEqual({
      problem: expect.stringContaining('Set AGENT_RELEASES_URL'),
    });
  });

  it.each([
    '192.168.2.70:7000',
    'ftp://elantris/releases',
    'not a url',
    'http://192.168.2.70:7000/api',
    'http://192.168.2.70:7000/?mirror=1',
    'http://tempestas:secret@192.168.2.70:7000',
  ])('refuses %s, which is not a plain server address', (setting) => {
    expect(readReleasesAddress(setting)).toEqual({
      problem: expect.stringContaining('is not a plain http(s) server address'),
    });
  });
});

describe('findRollBackVersion', () => {
  it('offers the version from before the last healthy update', () => {
    expect(
      findRollBackVersion(
        node(),
        update({ outcome: NodeUpdateOutcome.Healthy }),
      ),
    ).toBe('1.1.0');
  });

  it('offers nothing once the node runs another version', () => {
    expect(
      findRollBackVersion(
        node({ agentVersion: '1.1.2' }),
        update({ outcome: NodeUpdateOutcome.Healthy }),
      ),
    ).toBeNull();
  });

  it('does not offer to undo a roll back', () => {
    expect(
      findRollBackVersion(
        node({ agentVersion: '1.1.0' }),
        update({
          fromVersion: '1.1.1',
          toVersion: '1.1.0',
          isRollBack: true,
          outcome: NodeUpdateOutcome.Healthy,
        }),
      ),
    ).toBeNull();
  });

  it('offers nothing without a healthy update', () => {
    expect(findRollBackVersion(node(), null)).toBeNull();
  });
});

describe('isNewsAbout', () => {
  it('takes progress while the update runs', () => {
    expect(isNewsAbout(update(), status(UpdateState.Installing))).toBe(true);
  });

  it('lets a late final state replace a time-out, because the node knows better', () => {
    const timedOut = update({ outcome: NodeUpdateOutcome.TimedOut });

    expect(isNewsAbout(timedOut, status(UpdateState.Healthy))).toBe(true);
  });

  it('ignores late progress after a time-out', () => {
    const timedOut = update({ outcome: NodeUpdateOutcome.TimedOut });

    expect(isNewsAbout(timedOut, status(UpdateState.Installing))).toBe(false);
  });

  it('never reopens a finished update', () => {
    const healthy = update({ outcome: NodeUpdateOutcome.Healthy });

    expect(isNewsAbout(healthy, status(UpdateState.Failed))).toBe(false);
  });
});

describe('applyUpdateStatus', () => {
  it('records progress without finishing the update', () => {
    const inProgress = update();

    applyUpdateStatus(inProgress, status(UpdateState.Installing), LATER);

    expect(inProgress).toMatchObject({
      lastState: UpdateState.Installing,
      outcome: NodeUpdateOutcome.InProgress,
      lastHeardAt: LATER,
      finishedAt: null,
    });
  });

  it.each([
    [UpdateState.Healthy, NodeUpdateOutcome.Healthy],
    [UpdateState.RolledBack, NodeUpdateOutcome.RolledBack],
    [UpdateState.Failed, NodeUpdateOutcome.Failed],
  ])('finishes the update on %s', (state, outcome) => {
    const inProgress = update();

    applyUpdateStatus(inProgress, status(state, 'why'), LATER);

    expect(inProgress).toMatchObject({
      outcome,
      reason: 'why',
      finishedAt: LATER,
    });
  });
});

describe('stalled updates', () => {
  const waitedOut = new Date(STARTED_AT.getTime() + SILENCE_LIMIT_MS);

  it('stalls only once the node has been silent for the limit', () => {
    expect(isStalled(update(), LATER)).toBe(false);
    expect(isStalled(update(), waitedOut)).toBe(true);
    expect(
      isStalled(update({ outcome: NodeUpdateOutcome.Healthy }), waitedOut),
    ).toBe(false);
  });

  it('counts from the last status, so a slow update that still reports is not cut off', () => {
    const stillReporting = update({ lastHeardAt: LATER });

    expect(isStalled(stillReporting, waitedOut)).toBe(false);
  });

  it('times out with the last state heard', () => {
    const stalled = update({ lastState: UpdateState.Restarting });

    timeOut(stalled, waitedOut);

    expect(stalled).toMatchObject({
      outcome: NodeUpdateOutcome.TimedOut,
      finishedAt: waitedOut,
    });
    expect(stalled.reason).toContain('"restarting"');
  });

  it('says when nothing at all was heard', () => {
    const silent = update();

    timeOut(silent, waitedOut);

    expect(silent.reason).toContain('Nothing heard from the agent');
  });
});
