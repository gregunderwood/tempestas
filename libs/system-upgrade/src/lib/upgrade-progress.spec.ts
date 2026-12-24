import type {
  ReleaseStatus,
  PendingUpgrade,
  UpgradeOutcome,
  UpgradeState,
} from '@tempestas/domain';
import {
  NEVER_TAKEN_AFTER_MILLISECONDS,
  NEVER_TAKEN_REASON,
  UPGRADE_RUN_LIMIT_MILLISECONDS,
  advanceUpgradeProgress,
  describeUpgradeProgress,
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
  it('starts as requested, remembering what the box ran', () => {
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
    expect(progress.reason).toBe(NEVER_TAKEN_REASON);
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

  it('says only what it installed when it never knew what the box ran', () => {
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

  it('trusts the box’s word on a stale installing, not the browser’s clock', () => {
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
