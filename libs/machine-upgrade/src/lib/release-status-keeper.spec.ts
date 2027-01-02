import type { AvailableRelease, MirrorSync } from '@tempestas/domain';
import type { ReleaseSourceReading } from '@tempestas/release-source';
import {
  READ_INTERVAL_MILLISECONDS,
  ReleaseStatusKeeper,
  TICK_MILLISECONDS,
  type KeptReleaseStatus,
} from './release-status-keeper';

const STARTED_AT = new Date('2026-12-28T16:00:00.000Z');
const MISMATCH =
  'Packages does not match the hash the signed Release gives for it.';
const QUICK_RETRIES = 3;

const EARLIER_SYNC: MirrorSync = {
  outcome: 'synced',
  message: 'Serving v0.5.0.',
  attemptedAt: '2026-12-28T15:00:00Z',
  lastSyncedAt: '2026-12-28T15:00:00Z',
};
const FINISHED_SYNC: MirrorSync = {
  outcome: 'synced',
  message: 'Serving v0.6.0.',
  attemptedAt: '2026-12-28T16:00:01Z',
  lastSyncedAt: '2026-12-28T16:00:01Z',
};

function release(version: string): AvailableRelease {
  return {
    version,
    signedAt: '2026-12-28T15:00:00.000Z',
    notes: null,
    packages: [],
    hubContractRange: null,
  };
}

function offering(
  version: string,
  mirrorSync: MirrorSync = EARLIER_SYNC,
): ReleaseSourceReading {
  return {
    sourceUri: null,
    available: release(version),
    problem: null,
    mirrorSync,
  };
}

function mismatching(
  mirrorSync: MirrorSync = EARLIER_SYNC,
): ReleaseSourceReading {
  return { sourceUri: null, available: null, problem: MISMATCH, mirrorSync };
}

describe('ReleaseStatusKeeper', () => {
  let now: Date;
  let served: ReleaseSourceReading;
  let published: KeptReleaseStatus[];
  let warnings: string[];
  let readReleaseSource: ReturnType<
    typeof vi.fn<() => Promise<ReleaseSourceReading>>
  >;
  let keeper: ReleaseStatusKeeper<KeptReleaseStatus>;

  beforeEach(() => {
    now = STARTED_AT;
    served = offering('0.5.0');
    published = [];
    warnings = [];
    readReleaseSource = vi.fn(async () => served);
    keeper = new ReleaseStatusKeeper<KeptReleaseStatus>({
      running: { runningVersion: '0.5.0' },
      findNow: () => now,
      readReleaseSource,
      readUpgradeOutcome: async () => null,
      readPendingUpgrade: async () => null,
      readMore: async () => undefined,
      compose: (kept) => kept,
      publish: (status) => published.push(status),
      warn: (message) => warnings.push(message),
    });
  });

  async function refreshAfter(milliseconds: number): Promise<void> {
    now = new Date(now.getTime() + milliseconds);
    await keeper.refresh();
  }

  async function refreshOnTicks(count: number): Promise<void> {
    for (let tick = 0; tick < count; tick += 1) {
      await refreshAfter(TICK_MILLISECONDS);
    }
  }

  async function reportLastingMismatch(): Promise<void> {
    served = mismatching();
    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    await refreshOnTicks(QUICK_RETRIES);
    expect(keeper.findStatus()?.sourceProblem).toBe(MISMATCH);
    readReleaseSource.mockClear();
  }

  it('never reports a mismatch that heals on the next read after a sync', async () => {
    await keeper.refresh();
    const beforeSync = keeper.findStatus();
    keeper.noteSyncRequested(now);

    served = mismatching(FINISHED_SYNC);
    await refreshOnTicks(1);
    expect(keeper.findStatus()).toEqual(beforeSync);

    served = offering('0.6.0', FINISHED_SYNC);
    await refreshOnTicks(1);
    expect(keeper.findStatus()).toMatchObject({
      available: { version: '0.6.0' },
      sourceProblem: null,
      mirrorSync: FINISHED_SYNC,
      readAt: now.toISOString(),
    });
    expect(published.map((status) => status.sourceProblem)).toEqual([
      null,
      null,
    ]);
    expect(warnings).toEqual([]);
  });

  it('never reports a mismatch that a scheduled read meets and the next one does not', async () => {
    await keeper.refresh();
    served = mismatching();
    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    served = offering('0.5.0');
    await refreshOnTicks(1);

    expect(readReleaseSource).toHaveBeenCalledTimes(3);
    expect(published).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('reports a mismatch that lasts once the quick retries are used up, and offers nothing', async () => {
    await keeper.refresh();
    served = mismatching();
    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    await refreshOnTicks(QUICK_RETRIES - 1);
    expect(keeper.findStatus()?.sourceProblem).toBeNull();

    await refreshOnTicks(1);
    expect(keeper.findStatus()).toMatchObject({
      available: null,
      isNewerAvailable: false,
      sourceProblem: MISMATCH,
    });
    expect(warnings).toHaveLength(1);
  });

  it('reads a reported problem again only every few minutes, with no new burst', async () => {
    await keeper.refresh();
    await reportLastingMismatch();

    await refreshOnTicks(QUICK_RETRIES);
    expect(readReleaseSource).not.toHaveBeenCalled();

    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    await refreshOnTicks(QUICK_RETRIES);
    expect(readReleaseSource).toHaveBeenCalledTimes(1);
  });

  it('retries afresh when a problem that healed comes back', async () => {
    await keeper.refresh();
    await reportLastingMismatch();
    served = offering('0.6.0');
    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    expect(keeper.findStatus()?.sourceProblem).toBeNull();

    served = mismatching();
    await refreshAfter(READ_INTERVAL_MILLISECONDS);
    await refreshOnTicks(QUICK_RETRIES - 1);
    expect(keeper.findStatus()).toMatchObject({
      available: { version: '0.6.0' },
      sourceProblem: null,
    });

    await refreshOnTicks(1);
    expect(keeper.findStatus()?.sourceProblem).toBe(MISMATCH);
  });

  it('reports a problem at once with no earlier reading to keep, and retries it within the same limit', async () => {
    served = mismatching();
    await keeper.refresh();
    expect(keeper.findStatus()?.sourceProblem).toBe(MISMATCH);

    await refreshOnTicks(QUICK_RETRIES + 2);
    expect(readReleaseSource).toHaveBeenCalledTimes(1 + QUICK_RETRIES);
  });

  it('retries a mismatch met as a sync finishes, even when a problem was already reported', async () => {
    await keeper.refresh();
    await reportLastingMismatch();
    keeper.noteSyncRequested(now);
    const finishedSync = { ...FINISHED_SYNC, attemptedAt: now.toISOString() };

    served = mismatching(finishedSync);
    await refreshOnTicks(1);
    served = offering('0.6.0', finishedSync);
    await refreshOnTicks(1);

    expect(keeper.findStatus()).toMatchObject({
      available: { version: '0.6.0' },
      sourceProblem: null,
    });
  });
});
