import type {
  ReleaseStatus,
  PendingUpgrade,
  UnitFirstUpgrade,
  UpgradeOutcome,
  UpgradeState,
} from '@tempestas/domain';
import { UNIT_PREDATES_RELEASE_REQUESTS_REASON } from './release-request';
import {
  CONTAINER_HUB_UPGRADE_SUBJECT,
  LEADER_UPGRADE_SUBJECT,
} from './upgrade-subject';
import {
  NEVER_TAKEN_AFTER_MILLISECONDS,
  UNIT_FIRST_LOST_REASON,
  UPGRADE_RUN_LIMIT_MILLISECONDS,
  advanceUpgradeProgress,
  describeUpgradeProgress,
  didUpgradeEndBadly,
  isRefusedForOldUnit,
  isUpgradeFinished,
  isUpgradeRunning,
  resumeUpgradeProgress,
  startUpgradeProgress,
  type UpgradeEvent,
  type UpgradeProgress,
} from './upgrade-progress';

const REQUESTED_AT = '2026-12-23T20:00:00.000Z';
const REQUESTED_AT_MILLISECONDS = Date.parse(REQUESTED_AT);
const REQUEST_ID = 'system-7f3c';
const RUNNING_RELEASE = '0.4.0';
const NEXT_RELEASE = '0.5.0';
const APT_REASON = "E: Version '0.5.0' for 'tempestas-server' was not found";

const ACCEPTED: PendingUpgrade = {
  request: REQUEST_ID,
  release: NEXT_RELEASE,
};

function buildOutcome(
  state: UpgradeState,
  overrides: Partial<UpgradeOutcome> = {},
): UpgradeOutcome {
  return {
    request: REQUEST_ID,
    release: NEXT_RELEASE,
    package: null,
    version: null,
    state,
    reason: '',
    packages: [
      {
        package: 'tempestas-server',
        previousVersion: RUNNING_RELEASE,
        version: NEXT_RELEASE,
        installedVersion: state === 'installed' ? NEXT_RELEASE : null,
      },
    ],
    updatedAt: REQUESTED_AT,
    ...overrides,
  };
}

function buildRelease(overrides: Partial<ReleaseStatus> = {}): ReleaseStatus {
  return {
    runningVersion: RUNNING_RELEASE,
    available: null,
    isNewerAvailable: true,
    sourceProblem: null,
    readAt: REQUESTED_AT,
    mirrorSync: null,
    lastUpgrade: null,
    isUpgradeRunning: false,
    pendingUpgrade: null,
    upgradeUnit: null,
    unitFirstUpgrade: null,
    ...overrides,
  };
}

function statusEvent(
  release: ReleaseStatus,
  millisecondsAfterRequest = 1_000,
): UpgradeEvent {
  return {
    kind: 'status',
    release,
    at: REQUESTED_AT_MILLISECONDS + millisecondsAfterRequest,
  };
}

function follow(events: UpgradeEvent[]): UpgradeProgress {
  return events.reduce(
    advanceUpgradeProgress,
    startUpgradeProgress(ACCEPTED, RUNNING_RELEASE, REQUESTED_AT_MILLISECONDS),
  );
}

describe('following an upgrade', () => {
  it('starts as requested, remembering what the machine ran', () => {
    const progress = startUpgradeProgress(
      ACCEPTED,
      RUNNING_RELEASE,
      REQUESTED_AT_MILLISECONDS,
    );

    expect(progress.state).toBe('requested');
    expect(describeUpgradeProgress(progress)).toBe(
      'Asked for 0.5.0; waiting for the upgrade unit to take it',
    );
  });

  it('stays requested while the request waits in the unit’s folder', () => {
    const progress = follow([
      statusEvent(
        buildRelease({
          pendingUpgrade: { request: REQUEST_ID, release: NEXT_RELEASE },
        }),
      ),
    ]);

    expect(progress.state).toBe('requested');
  });

  it('is installing once status.json names the request', () => {
    const progress = follow([
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installing') })),
    ]);

    expect(progress.state).toBe('installing');
    expect(describeUpgradeProgress(progress)).toBe('Installing 0.5.0');
  });

  it('is restarting when the socket drops, and reconnecting when it is back', () => {
    const installing = statusEvent(
      buildRelease({ lastUpgrade: buildOutcome('installing') }),
    );

    const restarting = follow([installing, { kind: 'connection-lost' }]);
    const reconnecting = advanceUpgradeProgress(restarting, {
      kind: 'connection-back',
    });

    expect(restarting.state).toBe('restarting');
    expect(reconnecting.state).toBe('reconnecting');
    expect(describeUpgradeProgress(reconnecting)).toBe(
      'Reconnecting to the server',
    );
  });

  it('reads the outcome from status.json after the restart, with the version the server now runs', () => {
    const progress = follow([
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installing') })),
      { kind: 'connection-lost' },
      { kind: 'connection-back' },
      statusEvent(
        buildRelease({
          runningVersion: NEXT_RELEASE,
          lastUpgrade: buildOutcome('installed'),
        }),
        40_000,
      ),
    ]);

    expect(progress.state).toBe('installed');
    expect(describeUpgradeProgress(progress)).toBe(
      'Installed 0.5.0, was 0.4.0',
    );
  });

  it('goes back to installing when the restarted server still reads the run as installing', () => {
    const progress = follow([
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installing') })),
      { kind: 'connection-lost' },
      { kind: 'connection-back' },
      statusEvent(buildRelease({ lastUpgrade: null }), 30_000),
    ]);

    expect(progress.state).toBe('installing');
  });

  it('gives a failed run apt’s reason', () => {
    const progress = follow([
      statusEvent(
        buildRelease({
          lastUpgrade: buildOutcome('failed', { reason: APT_REASON }),
        }),
      ),
    ]);

    expect(progress.state).toBe('failed');
    expect(describeUpgradeProgress(progress)).toBe(
      `Upgrading to 0.5.0 failed: ${APT_REASON}`,
    );
  });

  it('gives a refused request the unit’s reason', () => {
    const reason = 'The tempestas source does not list release 0.5.0.';
    const progress = follow([
      statusEvent(
        buildRelease({ lastUpgrade: buildOutcome('refused', { reason }) }),
      ),
    ]);

    expect(progress.state).toBe('refused');
    expect(describeUpgradeProgress(progress)).toBe(
      `The upgrade unit refused 0.5.0: ${reason}`,
    );
  });

  it('fails a request the unit never took, saying so', () => {
    const progress = follow([
      statusEvent(
        buildRelease({
          lastUpgrade: buildOutcome('installed', { request: 'taldain-395' }),
        }),
        NEVER_TAKEN_AFTER_MILLISECONDS,
      ),
    ]);

    expect(progress.state).toBe('failed');
    expect(progress.reason).toBe(LEADER_UPGRADE_SUBJECT.neverTakenReason);
  });

  it('ignores an earlier request’s outcome', () => {
    const progress = follow([
      statusEvent(
        buildRelease({
          lastUpgrade: buildOutcome('installed', { request: 'taldain-395' }),
        }),
      ),
    ]);

    expect(progress.state).toBe('requested');
  });

  it('keeps a finished outcome whatever comes after it', () => {
    const progress = follow([
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installed') })),
      { kind: 'connection-lost' },
    ]);

    expect(isUpgradeFinished(progress)).toBe(true);
    expect(progress.state).toBe('installed');
  });

  it('says only what it installed when it never knew what the machine ran', () => {
    const progress = advanceUpgradeProgress(
      startUpgradeProgress(ACCEPTED, null, REQUESTED_AT_MILLISECONDS),
      statusEvent(
        buildRelease({
          runningVersion: NEXT_RELEASE,
          lastUpgrade: buildOutcome('installed', { packages: [] }),
        }),
      ),
    );

    expect(describeUpgradeProgress(progress)).toBe('Installed 0.5.0');
  });
});

describe('following an upgrade that upgrades the unit first', () => {
  const UNIT_REQUEST = `${REQUEST_ID}-unit`;
  const UNIT_VERSION = '0.5.0';
  const LIGHTS_REASON = 'Grow lights is on.';

  function buildUnitFirst(
    overrides: Partial<UnitFirstUpgrade> = {},
  ): UnitFirstUpgrade {
    return {
      request: REQUEST_ID,
      release: NEXT_RELEASE,
      unitRequest: UNIT_REQUEST,
      unitVersion: UNIT_VERSION,
      heldReason: null,
      isReleaseRequested: false,
      ...overrides,
    };
  }

  // As v0.4.0's unit writes it for a one-package request.
  function buildUnitOutcome(
    state: UpgradeState,
    overrides: Partial<UpgradeOutcome> = {},
  ): UpgradeOutcome {
    return {
      request: UNIT_REQUEST,
      release: null,
      package: 'tempestas-upgrade',
      version: UNIT_VERSION,
      state,
      reason: '',
      packages: [],
      updatedAt: REQUESTED_AT,
      ...overrides,
    };
  }

  function followUnitFirst(events: UpgradeEvent[]): UpgradeProgress {
    return events.reduce(
      advanceUpgradeProgress,
      startUpgradeProgress(
        { ...ACCEPTED, unitRequest: UNIT_REQUEST },
        RUNNING_RELEASE,
        REQUESTED_AT_MILLISECONDS,
      ),
    );
  }

  it('starts by naming the unit step', () => {
    const progress = followUnitFirst([]);

    expect(progress.state).toBe('upgrading-unit');
    expect(describeUpgradeProgress(progress)).toBe(
      'Upgrading the upgrade unit first, so it takes the request for 0.5.0',
    );
  });

  it('stays on the unit step while the unit installs itself and the server has not yet asked for the release', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst(),
          lastUpgrade: buildUnitOutcome('installing'),
        }),
      ),
      statusEvent(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst(),
          lastUpgrade: buildUnitOutcome('installed'),
        }),
        NEVER_TAKEN_AFTER_MILLISECONDS + 1_000,
      ),
    ]);

    expect(progress.state).toBe('upgrading-unit');
  });

  it('then follows the release request the server leaves, through to the release installed', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst(),
          lastUpgrade: buildUnitOutcome('installed'),
        }),
      ),
      statusEvent(
        buildRelease({
          pendingUpgrade: { request: REQUEST_ID, release: NEXT_RELEASE },
          lastUpgrade: buildUnitOutcome('installed'),
        }),
        6_000,
      ),
    ]);
    expect(progress.state).toBe('requested');
    expect(progress.step).toBe('release');

    const installed = [
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installing') })),
      { kind: 'connection-lost' } as const,
      { kind: 'connection-back' } as const,
      statusEvent(
        buildRelease({
          runningVersion: NEXT_RELEASE,
          lastUpgrade: buildOutcome('installed'),
        }),
        40_000,
      ),
    ].reduce(advanceUpgradeProgress, progress);
    expect(describeUpgradeProgress(installed)).toBe(
      'Installed 0.5.0, was 0.4.0',
    );
  });

  it('follows the release request once the server says it left it, though the unit has already taken it from the folder', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst({ isReleaseRequested: true }),
          lastUpgrade: buildUnitOutcome('installed'),
        }),
        6_000,
      ),
      statusEvent(buildRelease({ lastUpgrade: buildOutcome('installing') })),
    ]);

    expect(progress.step).toBe('release');
    expect(progress.state).toBe('installing');
  });

  it('times the release request’s wait from when the server left it, not from the press', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          pendingUpgrade: { request: REQUEST_ID, release: NEXT_RELEASE },
        }),
        NEVER_TAKEN_AFTER_MILLISECONDS - 1_000,
      ),
      statusEvent(buildRelease(), NEVER_TAKEN_AFTER_MILLISECONDS + 1_000),
    ]);

    expect(progress.state).toBe('requested');
  });

  it('holds when the server did not go on to the release, with its reason', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst({ heldReason: LIGHTS_REASON }),
          lastUpgrade: buildUnitOutcome('installed'),
        }),
      ),
    ]);

    expect(progress.state).toBe('held');
    expect(isUpgradeFinished(progress)).toBe(true);
    expect(describeUpgradeProgress(progress)).toBe(
      `The upgrade unit was upgraded, but 0.5.0 was not asked for: ${LIGHTS_REASON}`,
    );
  });

  it('says so when the server lost the release step after the unit was upgraded', () => {
    const progress = followUnitFirst([
      statusEvent(buildRelease({ lastUpgrade: buildUnitOutcome('installed') })),
    ]);

    expect(progress.state).toBe('held');
    expect(progress.reason).toBe(UNIT_FIRST_LOST_REASON);
  });

  it('gives a refused unit step the unit’s reason, naming the step', () => {
    const reason = 'tempestas-upgrade is not installed here.';
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({
          lastUpgrade: buildUnitOutcome('refused', { reason }),
        }),
      ),
    ]);

    expect(progress.state).toBe('refused');
    expect(describeUpgradeProgress(progress)).toBe(
      `The upgrade unit refused to upgrade itself first, so 0.5.0 was not asked for: ${reason}`,
    );
  });

  it('fails a unit step the unit never took', () => {
    const progress = followUnitFirst([
      statusEvent(
        buildRelease({ unitFirstUpgrade: buildUnitFirst() }),
        NEVER_TAKEN_AFTER_MILLISECONDS,
      ),
    ]);

    expect(progress.state).toBe('failed');
    expect(progress.reason).toBe(LEADER_UPGRADE_SUBJECT.neverTakenReason);
  });

  it('is picked up by a page opened during the unit step', () => {
    const progress = resumeUpgradeProgress(
      buildRelease({
        unitFirstUpgrade: buildUnitFirst(),
        lastUpgrade: buildUnitOutcome('installing'),
      }),
      REQUESTED_AT_MILLISECONDS,
    );

    expect(progress?.state).toBe('upgrading-unit');
    expect(progress?.unitRequest).toBe(UNIT_REQUEST);
    expect(progress?.isTaken).toBe(true);
  });

  it('is picked up on the release step by a page opened after the server left the release request', () => {
    const progress = resumeUpgradeProgress(
      buildRelease({
        unitFirstUpgrade: buildUnitFirst({ isReleaseRequested: true }),
        lastUpgrade: buildUnitOutcome('installed'),
      }),
      REQUESTED_AT_MILLISECONDS,
    );

    expect(progress?.step).toBe('release');
    expect(progress?.state).toBe('requested');
    expect(progress?.request).toBe(REQUEST_ID);
  });

  it('is not picked up once held', () => {
    expect(
      resumeUpgradeProgress(
        buildRelease({
          unitFirstUpgrade: buildUnitFirst({ heldReason: LIGHTS_REASON }),
        }),
        REQUESTED_AT_MILLISECONDS,
      ),
    ).toBeNull();
  });
});

describe('a release request refused by a unit older than release requests', () => {
  // v0.4.0's unit reads 'release' as a package name, refuses it, and keeps no field after the id.
  const refusedByOldUnit = buildOutcome('refused', {
    release: null,
    reason: UNIT_PREDATES_RELEASE_REQUESTS_REASON,
    packages: [],
  });

  it('is explained as a unit that must be upgraded first, not with the unit’s bare words', () => {
    const progress = follow([
      statusEvent(buildRelease({ lastUpgrade: refusedByOldUnit })),
    ]);

    expect(progress.isRefusedForOldUnit).toBe(true);
    expect(isRefusedForOldUnit(refusedByOldUnit)).toBe(true);
    expect(describeUpgradeProgress(progress)).toBe(
      'This machine’s upgrade unit is older than release requests, so it refused 0.5.0 and nothing changed. Upgrade the unit first, then the release.',
    );
  });

  it('is not mistaken for a new unit’s refusal of a package', () => {
    expect(
      isRefusedForOldUnit(
        buildOutcome('refused', {
          reason: 'The tempestas source does not list release 0.5.0.',
        }),
      ),
    ).toBe(false);
  });
});

describe('resuming an upgrade on a page opened part-way', () => {
  const now = REQUESTED_AT_MILLISECONDS + 5_000;

  it('picks up a request that waits for the unit', () => {
    const progress = resumeUpgradeProgress(
      buildRelease({
        pendingUpgrade: { request: REQUEST_ID, release: NEXT_RELEASE },
      }),
      now,
    );

    expect(progress?.state).toBe('requested');
    expect(progress?.request).toBe(REQUEST_ID);
  });

  it('picks up a release the unit is installing, with what the server ran', () => {
    const progress = resumeUpgradeProgress(
      buildRelease({
        lastUpgrade: buildOutcome('installing'),
        isUpgradeRunning: true,
      }),
      now,
    );

    expect(progress?.state).toBe('installing');
    expect(progress?.fromVersion).toBe(RUNNING_RELEASE);
  });

  it('trusts the machine’s word on a stale installing, not the browser’s clock', () => {
    expect(
      resumeUpgradeProgress(
        buildRelease({
          lastUpgrade: buildOutcome('installing'),
          isUpgradeRunning: false,
        }),
        now,
      ),
    ).toBeNull();
  });

  it('times the wait for the unit from when this page began following', () => {
    const pageOpenedAt = REQUESTED_AT_MILLISECONDS + 30 * 60_000;
    const resumed = resumeUpgradeProgress(
      buildRelease({
        pendingUpgrade: { request: REQUEST_ID, release: NEXT_RELEASE },
      }),
      pageOpenedAt,
    );

    const progress = advanceUpgradeProgress(resumed as UpgradeProgress, {
      kind: 'status',
      release: buildRelease(),
      at: pageOpenedAt + 1_000,
    });

    expect(progress.state).toBe('requested');
  });

  it('picks up nothing once the last upgrade has finished', () => {
    expect(
      resumeUpgradeProgress(
        buildRelease({ lastUpgrade: buildOutcome('installed') }),
        now,
      ),
    ).toBeNull();
  });
});

describe('isUpgradeRunning', () => {
  it('is true while the unit installs', () => {
    expect(
      isUpgradeRunning(
        buildOutcome('installing'),
        REQUESTED_AT_MILLISECONDS + 60_000,
      ),
    ).toBe(true);
  });

  it('is false for an installing a power cut left behind', () => {
    expect(
      isUpgradeRunning(
        buildOutcome('installing'),
        REQUESTED_AT_MILLISECONDS + UPGRADE_RUN_LIMIT_MILLISECONDS,
      ),
    ).toBe(false);
  });

  it('is false once the run has finished, or when there is none', () => {
    expect(
      isUpgradeRunning(buildOutcome('failed'), REQUESTED_AT_MILLISECONDS),
    ).toBe(false);
    expect(isUpgradeRunning(null, REQUESTED_AT_MILLISECONDS)).toBe(false);
  });
});

describe('following a hub upgrade its container host installs', () => {
  const PRESSED_AT = '2026-12-23T20:00:00.400Z';
  const hostOutcome = (
    state: UpgradeState,
    updatedAt: string,
    reason = '',
  ): UpgradeOutcome =>
    buildOutcome(state, { request: null, updatedAt, reason, packages: [] });

  function followHub(...outcomes: UpgradeOutcome[]): UpgradeProgress {
    return outcomes
      .map((lastUpgrade) => statusEvent(buildRelease({ lastUpgrade })))
      .reduce(
        advanceUpgradeProgress,
        startUpgradeProgress(
          { ...ACCEPTED, requestedAt: PRESSED_AT },
          RUNNING_RELEASE,
          REQUESTED_AT_MILLISECONDS,
          CONTAINER_HUB_UPGRADE_SUBJECT,
        ),
      );
  }

  it('knows the host’s outcome by its release and time, as it carries no request id', () => {
    const progress = followHub(
      hostOutcome('installing', '2026-12-23T20:00:00Z'),
    );

    expect(progress.state).toBe('installing');
  });

  it('does not take an earlier try at the same release for this one', () => {
    const progress = followHub(
      hostOutcome('rolled-back', '2026-12-23T19:00:00Z', 'unhealthy'),
    );

    expect(progress.state).toBe('requested');
    expect(describeUpgradeProgress(progress)).toBe(
      'Asked for 0.5.0; waiting for the hub’s host to take it',
    );
  });

  it('ends with the host’s reason when it puts the old release back', () => {
    const progress = followHub(
      hostOutcome('installing', '2026-12-23T20:00:01Z'),
      hostOutcome('rolled-back', '2026-12-23T20:03:00Z', 'hub never healthy'),
    );

    expect(isUpgradeFinished(progress)).toBe(true);
    expect(didUpgradeEndBadly(progress)).toBe(true);
    expect(describeUpgradeProgress(progress)).toBe(
      '0.5.0 did not come up, so the hub’s host put 0.4.0 back: hub never healthy',
    );
  });

  it('picks up an upgrade the host is already making, and its end', () => {
    const installing = hostOutcome('installing', '2026-12-23T20:00:01Z');
    const resumed = resumeUpgradeProgress(
      buildRelease({ lastUpgrade: installing, isUpgradeRunning: true }),
      REQUESTED_AT_MILLISECONDS,
      CONTAINER_HUB_UPGRADE_SUBJECT,
    );
    if (!resumed) {
      throw new Error('The running upgrade was not picked up');
    }
    const finished = advanceUpgradeProgress(
      resumed,
      statusEvent(
        buildRelease({
          runningVersion: NEXT_RELEASE,
          lastUpgrade: hostOutcome('installed', '2026-12-23T20:01:00Z'),
        }),
      ),
    );

    expect(finished.state).toBe('installed');
    expect(finished.installedVersion).toBe(NEXT_RELEASE);
  });
});
