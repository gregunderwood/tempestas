import { ConfigService } from '@nestjs/config';
import {
  READ_INTERVAL_MILLISECONDS,
  SYNC_WAIT_MILLISECONDS,
  TICK_MILLISECONDS,
  type InstalledVersionReader,
} from '@tempestas/machine-upgrade';
import type {
  AvailableRelease,
  MirrorSync,
  PendingUpgrade,
  ReleaseStatus,
  UnitFirstUpgrade,
  UpgradeOutcome,
} from '@tempestas/domain';
import type { ReleaseSourceReading } from '@tempestas/release-source';
import { UPGRADE_RUN_LIMIT_MILLISECONDS } from '@tempestas/system-upgrade';
import { FixedClock } from '../common/clock';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import { SystemSettings } from './system-settings';
import { SystemStatusService } from './system-status.service';

const NOW = new Date('2026-12-22T16:00:00.000Z');
const SOURCE_URI = 'http://127.0.0.1:8642/release/';

function release(version: string): AvailableRelease {
  return {
    version,
    signedAt: '2026-12-22T15:00:00.000Z',
    notes: `Notes for ${version}`,
    packages: [{ name: 'tempestas-server', version }],
    hubContractRange: null,
  };
}

const SYNCED: MirrorSync = {
  outcome: 'synced',
  message: 'Serving v0.5.0: 6 packages, each checked against its signed index.',
  attemptedAt: '2026-12-22T15:59:00Z',
  lastSyncedAt: '2026-12-22T15:59:00Z',
};

const FAILED: MirrorSync = {
  outcome: 'failed',
  message: 'Could not download https://api.github.com/: no route to host',
  attemptedAt: '2026-12-22T15:59:00Z',
  lastSyncedAt: '2026-12-20T08:00:00Z',
};

const INSTALLED: UpgradeOutcome = {
  request: 'upgrade-1',
  release: '0.4.0',
  package: null,
  version: null,
  state: 'installed',
  reason: '',
  packages: [],
  updatedAt: '2026-12-22T09:00:00Z',
};

function readingOf(
  available: AvailableRelease | null,
  overrides: Partial<ReleaseSourceReading> = {},
): ReleaseSourceReading {
  return {
    sourceUri: SOURCE_URI,
    available,
    problem: null,
    mirrorSync: SYNCED,
    ...overrides,
  };
}

interface Setup {
  runningVersion?: string | null;
  readings?: (ReleaseSourceReading | Error)[];
  upgrade?: UpgradeOutcome | null;
  pendingUpgrade?: PendingUpgrade | null;
  unitVersion?: string | null;
  readUnitVersion?: InstalledVersionReader;
}

function makeService(setup: Setup = {}) {
  const clock = new FixedClock(NOW);
  const readings = [...(setup.readings ?? [readingOf(release('0.5.0'))])];
  const readReleaseSource = vi.fn(async () => {
    const next = readings.length > 1 ? readings.shift() : readings[0];
    if (next instanceof Error) {
      throw next;
    }
    return next as ReleaseSourceReading;
  });
  const publishReleaseStatus = vi.fn();
  const settings = Object.assign(new SystemSettings(new ConfigService({})), {
    runningVersion:
      setup.runningVersion === undefined ? '0.4.0' : setup.runningVersion,
  });
  const service = new SystemStatusService(
    settings,
    { publishReleaseStatus } as unknown as RealtimeGateway,
    clock,
    readReleaseSource,
    async () => setup.upgrade ?? null,
    async () => setup.pendingUpgrade ?? null,
    setup.readUnitVersion ?? (async () => setup.unitVersion ?? null),
  );
  return { service, clock, readReleaseSource, publishReleaseStatus };
}

function advance(clock: FixedClock, milliseconds: number): void {
  clock.set(new Date(clock.now().getTime() + milliseconds));
}

describe('SystemStatusService', () => {
  it('knows nothing before its first read', () => {
    expect(makeService().service.findReleaseStatus()).toBeNull();
  });

  it('offers a newer release than the one running, with its notes and packages', async () => {
    const { service } = makeService();
    await service.refresh();

    expect(service.findReleaseStatus()).toEqual<ReleaseStatus>({
      runningVersion: '0.4.0',
      available: release('0.5.0'),
      isNewerAvailable: true,
      sourceProblem: null,
      readAt: NOW.toISOString(),
      mirrorSync: SYNCED,
      lastUpgrade: null,
      isUpgradeRunning: false,
      pendingUpgrade: null,
      upgradeUnit: { version: null, predatesReleaseRequests: false },
      unitFirstUpgrade: null,
    });
  });

  it('reports the machine’s upgrade unit, and whether it predates release requests', async () => {
    const { service } = makeService({ unitVersion: '0.4.0' });
    await service.refresh();

    expect(service.findReleaseStatus()?.upgradeUnit).toEqual({
      version: '0.4.0',
      predatesReleaseRequests: true,
    });
  });

  it('reports an upgrade that goes through the unit first, as the request service notes it', async () => {
    const { service } = makeService();
    await service.refresh();
    const unitFirst = {
      request: 'system-7',
      release: '0.5.0',
      unitRequest: 'system-7-unit',
      unitVersion: '0.5.0',
      heldReason: null,
      isReleaseRequested: false,
    };

    service.noteUnitFirstUpgrade(unitFirst);

    expect(service.findReleaseStatus()?.unitFirstUpgrade).toEqual(unitFirst);
  });

  describe('once the release request of an upgrade through the unit is left', () => {
    const UNIT_FIRST: UnitFirstUpgrade = {
      request: 'system-7',
      release: '0.5.0',
      unitRequest: 'system-7-unit',
      unitVersion: '0.5.0',
      heldReason: null,
      isReleaseRequested: false,
    };
    const UNIT_STEP_INSTALLED: UpgradeOutcome = {
      ...INSTALLED,
      request: UNIT_FIRST.unitRequest,
      release: null,
      package: 'tempestas-upgrade',
      version: '0.5.0',
    };

    it('never publishes the unit step installed with neither the release request nor the upgrade, for a read that began before it was left', async () => {
      let finishUnitRead: ((version: string) => void) | undefined;
      const { service, publishReleaseStatus } = makeService({
        upgrade: UNIT_STEP_INSTALLED,
        readUnitVersion: () =>
          new Promise((resolve) => {
            finishUnitRead = resolve;
          }),
      });
      service.noteUnitFirstUpgrade(UNIT_FIRST);
      const slowRead = service.refresh();

      await vi.waitFor(() => expect(finishUnitRead).not.toBeUndefined());
      service.noteUnitFirstUpgrade({ ...UNIT_FIRST, isReleaseRequested: true });
      finishUnitRead?.('0.5.0');
      await slowRead;

      const published = publishReleaseStatus.mock
        .lastCall?.[0] as ReleaseStatus;
      expect(published.pendingUpgrade).toBeNull();
      expect(published.lastUpgrade?.request).toBe(UNIT_FIRST.unitRequest);
      expect(published.unitFirstUpgrade).toMatchObject({
        request: UNIT_FIRST.request,
        isReleaseRequested: true,
      });
    });

    it('forgets the upgrade in the same read that finds status.json naming the release request', async () => {
      const naming: UpgradeOutcome = {
        ...INSTALLED,
        request: UNIT_FIRST.request,
        release: '0.5.0',
        state: 'installing',
        updatedAt: NOW.toISOString(),
      };
      const { service, publishReleaseStatus } = makeService({
        upgrade: naming,
      });
      service.noteUnitFirstUpgrade({ ...UNIT_FIRST, isReleaseRequested: true });

      await service.refresh();

      const published = publishReleaseStatus.mock
        .lastCall?.[0] as ReleaseStatus;
      expect(published.lastUpgrade?.request).toBe(UNIT_FIRST.request);
      expect(published.unitFirstUpgrade).toBeNull();
    });

    it('keeps an upgrade still waiting for its unit step', async () => {
      const { service } = makeService({ upgrade: UNIT_STEP_INSTALLED });
      service.noteUnitFirstUpgrade(UNIT_FIRST);

      await service.refresh();

      expect(service.findUnitFirstUpgrade()).toEqual(UNIT_FIRST);
    });
  });

  it('offers nothing newer when the source serves the running release', async () => {
    const { service } = makeService({
      readings: [readingOf(release('0.4.0'))],
    });
    await service.refresh();

    expect(service.findReleaseStatus()?.isNewerAvailable).toBe(false);
  });

  it('takes a checkout build of the release as that release', async () => {
    const { service } = makeService({
      runningVersion: '0.5.0+3.gec887cd',
    });
    await service.refresh();

    expect(service.findReleaseStatus()?.isNewerAvailable).toBe(false);
  });

  it('offers nothing when it cannot tell what it runs', async () => {
    const { service } = makeService({ runningVersion: null });
    await service.refresh();

    expect(service.findReleaseStatus()?.isNewerAvailable).toBe(false);
  });

  it('says why when it cannot read the source, and offers nothing', async () => {
    const problem =
      'could not reach http://127.0.0.1:8642/release/InRelease: fetch failed';
    const { service } = makeService({
      readings: [readingOf(null, { problem, mirrorSync: null })],
    });
    await service.refresh();

    expect(service.findReleaseStatus()).toMatchObject({
      available: null,
      isNewerAvailable: false,
      sourceProblem: problem,
      mirrorSync: null,
    });
  });

  // A stalled mirror still serves a valid index, so the failure must travel beside the release, never be hidden by it.
  it('shows a mirror whose last sync failed as failed, never as up to date', async () => {
    const { service } = makeService({
      readings: [readingOf(release('0.4.0'), { mirrorSync: FAILED })],
    });
    await service.refresh();

    expect(service.findReleaseStatus()).toMatchObject({
      isNewerAvailable: false,
      mirrorSync: {
        outcome: 'failed',
        lastSyncedAt: '2026-12-20T08:00:00Z',
      },
    });
  });

  it('carries the last upgrade’s outcome', async () => {
    const { service } = makeService({ upgrade: INSTALLED });
    await service.refresh();

    expect(service.findReleaseStatus()?.lastUpgrade).toEqual(INSTALLED);
  });

  it('says an installing is running by its own clock, and pushes the change once it goes stale', async () => {
    const installing: UpgradeOutcome = {
      ...INSTALLED,
      state: 'installing',
      updatedAt: NOW.toISOString(),
    };
    const { service, clock, publishReleaseStatus } = makeService({
      upgrade: installing,
    });
    await service.refresh();
    expect(service.findReleaseStatus()?.isUpgradeRunning).toBe(true);

    advance(clock, UPGRADE_RUN_LIMIT_MILLISECONDS);
    await service.refresh();

    expect(publishReleaseStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ isUpgradeRunning: false }),
    );
  });

  it('carries a release request that waits for the upgrade unit, and pushes it', async () => {
    const pendingUpgrade = { request: 'system-1', release: '0.5.0' };
    const { service, publishReleaseStatus } = makeService({ pendingUpgrade });
    await service.refresh();

    expect(service.findReleaseStatus()?.pendingUpgrade).toEqual(pendingUpgrade);
    expect(publishReleaseStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ pendingUpgrade }),
    );
  });

  // Every caller is a timer or the server's start; a reader that throws must not reach either.
  it('never throws when reading the source throws, and keeps what it had', async () => {
    const { service, clock } = makeService({
      readings: [readingOf(release('0.5.0')), new Error('gpgv went away')],
    });
    await service.refresh();
    advance(clock, READ_INTERVAL_MILLISECONDS);

    await expect(service.refresh()).resolves.toBeUndefined();
    expect(service.findReleaseStatus()?.available?.version).toBe('0.5.0');
  });

  it('does not hold up the server’s start while the source does not answer', () => {
    const { service, readReleaseSource } = makeService();
    readReleaseSource.mockReturnValue(new Promise(() => undefined));

    expect(service.onModuleInit()).toBeUndefined();
  });

  it('reads the source again only every few minutes', async () => {
    const { service, clock, readReleaseSource } = makeService();
    await service.refresh();
    advance(clock, TICK_MILLISECONDS);
    await service.refresh();
    expect(readReleaseSource).toHaveBeenCalledTimes(1);

    advance(clock, READ_INTERVAL_MILLISECONDS);
    await service.refresh();
    expect(readReleaseSource).toHaveBeenCalledTimes(2);
  });

  it('reads every tick after Sync now, until the mirror records a sync since the request', async () => {
    const synced = { ...SYNCED, attemptedAt: '2026-12-22T16:00:10Z' };
    const { service, clock, readReleaseSource } = makeService({
      readings: [
        readingOf(release('0.4.0')),
        readingOf(release('0.4.0')),
        readingOf(release('0.5.0'), { mirrorSync: synced }),
      ],
    });
    await service.refresh();
    service.noteSyncRequested(clock.now());

    advance(clock, TICK_MILLISECONDS);
    await service.refresh();
    advance(clock, TICK_MILLISECONDS);
    await service.refresh();
    advance(clock, TICK_MILLISECONDS);
    await service.refresh();

    expect(readReleaseSource).toHaveBeenCalledTimes(3);
    expect(service.findReleaseStatus()?.available?.version).toBe('0.5.0');
  });

  it('never shows a mismatch met while the mirror swaps its index, and offers the synced release on the next read', async () => {
    const synced = { ...SYNCED, attemptedAt: '2026-12-22T16:00:10Z' };
    const { service, clock, publishReleaseStatus } = makeService({
      readings: [
        readingOf(release('0.4.0')),
        readingOf(null, {
          problem:
            'Packages does not match the hash the signed Release gives for it.',
          mirrorSync: synced,
        }),
        readingOf(release('0.5.0'), { mirrorSync: synced }),
      ],
    });
    await service.refresh();
    service.noteSyncRequested(clock.now());

    advance(clock, TICK_MILLISECONDS);
    await service.refresh();
    expect(service.findReleaseStatus()).toMatchObject({
      available: { version: '0.4.0' },
      sourceProblem: null,
      mirrorSync: SYNCED,
    });

    advance(clock, TICK_MILLISECONDS);
    await service.refresh();
    expect(
      publishReleaseStatus.mock.calls.map(([status]) => [
        (status as ReleaseStatus).available?.version,
        (status as ReleaseStatus).sourceProblem,
      ]),
    ).toEqual([
      ['0.4.0', null],
      ['0.5.0', null],
    ]);
  });

  it('stops reading every tick when the mirror never answers a Sync now', async () => {
    const { service, clock, readReleaseSource } = makeService();
    await service.refresh();
    service.noteSyncRequested(clock.now());

    advance(clock, SYNC_WAIT_MILLISECONDS);
    await service.refresh();
    expect(readReleaseSource).toHaveBeenCalledTimes(1);
  });

  it('pushes the status over the socket when it changes, not on every read', async () => {
    const { service, clock, publishReleaseStatus } = makeService({
      readings: [
        readingOf(release('0.4.0')),
        readingOf(release('0.4.0')),
        readingOf(release('0.5.0')),
      ],
    });
    await service.refresh();
    advance(clock, READ_INTERVAL_MILLISECONDS);
    await service.refresh();
    advance(clock, READ_INTERVAL_MILLISECONDS);
    await service.refresh();

    expect(
      publishReleaseStatus.mock.calls.map(
        (call) => (call[0] as ReleaseStatus).available?.version,
      ),
    ).toEqual(['0.4.0', '0.5.0']);
  });
});
