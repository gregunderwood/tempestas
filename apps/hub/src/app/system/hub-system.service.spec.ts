import {
  READ_INTERVAL_MILLISECONDS,
  RequestRefusal,
  TICK_MILLISECONDS,
  refuseUpgradeAsUnavailable,
} from '@tempestas/machine-upgrade';
import {
  ApiErrorCode,
  HUB_LIVE_EVENTS,
  type AvailableRelease,
  type HubSiteStatus,
  type PendingUpgrade,
  type UpgradeOutcome,
} from '@tempestas/domain';
import type { ReleaseSourceReading } from '@tempestas/release-source';
import {
  NEVER_TAKEN_AFTER_MILLISECONDS,
  TAKEN_BACK_AFTER_MILLISECONDS,
} from '@tempestas/system-upgrade';
import { catchLaterRefusal } from '../../testing/catch-refusal';
import { FixedClock } from '../common/clock';
import type { SiteHealthService } from '../sites/site-health.service';
import type { OwnerTopic, SitesFeed } from '../sites/sites-feed';
import type { SitesService } from '../sites/sites.service';
import type { HubSystemSettings } from './hub-system-settings';
import { HubSystemService } from './hub-system.service';
import { UpgradePath, type HostReadiness } from './upgrade-path';

const NOW = new Date('2026-12-26T16:00:00.000Z');

const OFFERED: AvailableRelease = {
  version: '0.6.0',
  signedAt: '2026-12-26T15:00:00.000Z',
  notes: null,
  packages: [],
  hubContractRange: { major: 1, oldestMinor: 1, newestMinor: 1 },
};

const SERVED: HubSiteStatus = {
  reach: 'reachable',
  productVersion: '0.5.0',
  hubContract: '1.1',
  availableRelease: null,
  reportsRelease: true,
  lastSeenAt: null,
  checkedAt: null,
};

const INSTALLING: UpgradeOutcome = {
  request: null,
  release: '0.6.0',
  package: null,
  version: null,
  state: 'installing',
  reason: '',
  packages: [],
  updatedAt: NOW.toISOString(),
};

class StandInPath extends UpgradePath {
  readonly upgrader = 'nuwa';
  readonly takenBackReason = 'Nobody took it.';
  readonly requested: string[] = [];
  available: AvailableRelease | null = OFFERED;
  problem: string | null = null;
  outcome: UpgradeOutcome | null = null;
  waiting: PendingUpgrade | null = null;
  readiness: HostReadiness = {
    refusals: [],
    caution: null,
    upgradeUnit: null,
  };

  async readReleaseSource(): Promise<ReleaseSourceReading> {
    return {
      sourceUri: null,
      available: this.problem ? null : this.available,
      problem: this.problem,
      mirrorSync: null,
    };
  }

  async readUpgradeOutcome(): Promise<UpgradeOutcome | null> {
    return this.outcome;
  }

  async readPendingUpgrade(): Promise<PendingUpgrade | null> {
    return this.waiting;
  }

  takeBackRequest(leftBy: Date): boolean {
    if (!this.waiting || Date.parse(this.waiting.requestedAt ?? '') > +leftBy) {
      return false;
    }
    this.waiting = null;
    return true;
  }

  async readHostReadiness(): Promise<HostReadiness> {
    return this.readiness;
  }

  requestUpgrade(release: string, isUnderWay: boolean): PendingUpgrade {
    if (isUnderWay || this.waiting) {
      throw new RequestRefusal(ApiErrorCode.UpgradeAlreadyRequested, 409, '');
    }
    this.requested.push(release);
    return { request: null, release };
  }

  requestSync(): void {
    this.requested.push('sync');
  }
}

describe('HubSystemService', () => {
  let path: StandInPath;
  let clock: FixedClock;
  let site: HubSiteStatus;
  let leaderSaysNow: HubSiteStatus;
  let pushes: OwnerTopic[];
  let topics: OwnerTopic[];
  let service: HubSystemService;
  let announceSiteChange: () => void;
  let isCheckTooSoon: boolean;

  beforeEach(() => {
    path = new StandInPath();
    clock = new FixedClock(NOW);
    site = SERVED;
    leaderSaysNow = SERVED;
    isCheckTooSoon = false;
    pushes = [];
    topics = [];
    service = new HubSystemService(
      { runningVersion: '0.5.0' } as HubSystemSettings,
      path,
      {
        listReports: async () => [{ displayName: 'Taldain', status: site }],
      } as unknown as SitesService,
      {
        refreshAll: async () => {
          site = leaderSaysNow;
        },
        checkAgain: async () => {
          if (isCheckTooSoon) {
            return false;
          }
          site = leaderSaysNow;
          return true;
        },
        onChange: (listener: () => void) => {
          announceSiteChange = listener;
          return () => undefined;
        },
      } as unknown as SiteHealthService,
      {
        addOwnerTopic: (topic: OwnerTopic) => topics.push(topic),
        pushToOwners: async (topic: OwnerTopic) => {
          pushes.push(topic);
        },
      } as unknown as SitesFeed,
      clock,
    );
    service.onModuleInit();
  });

  afterEach(() => service.onModuleDestroy());

  it('knows nothing of releases before its first read', () => {
    expect(service.findStatus()).toEqual({
      upgrader: 'nuwa',
      release: null,
      blockers: [],
      siteCheck: null,
      caution: null,
    });
  });

  it('shows no release until the host and every site are read too', async () => {
    let finishHostRead: () => void = () => undefined;
    vi.spyOn(path, 'readHostReadiness').mockReturnValueOnce(
      new Promise((resolve) => {
        finishHostRead = () => resolve(path.readiness);
      }),
    );
    const refreshed = service.refresh();
    await vi.waitFor(() => expect(path.readHostReadiness).toHaveBeenCalled());
    expect(service.findStatus().release).toBeNull();

    finishHostRead();
    await refreshed;
    expect(service.findStatus().release).not.toBeNull();
  });

  it('offers a newer release with nothing in its way', async () => {
    await service.refresh();

    expect(service.findStatus()).toMatchObject({
      release: {
        runningVersion: '0.5.0',
        isNewerAvailable: true,
        available: OFFERED,
      },
      blockers: [],
    });
  });

  it('tells its owner only when something changed, under the owner’s own event', async () => {
    await service.refresh();
    await service.refresh();
    expect(topics.map((topic) => topic.event)).toEqual([
      HUB_LIVE_EVENTS.system,
    ]);
    expect(pushes).toEqual(topics);
    expect(topics[0].read()).toEqual(service.findStatus());

    site = { ...SERVED, reach: 'unreachable' };
    announceSiteChange();
    await vi.waitFor(() => expect(pushes).toHaveLength(2));
  });

  describe('when the owner checks the sites again', () => {
    const FIRST_CHECK = '2026-12-26T15:57:00.000Z';
    const SECOND_CHECK = '2026-12-26T16:00:00.000Z';

    beforeEach(async () => {
      site = { ...SERVED, reach: 'unreachable', checkedAt: FIRST_CHECK };
      await service.refresh();
    });

    it('clears a site that is back from what holds the upgrade up, and tells the owner', async () => {
      expect(service.findStatus().siteCheck).toEqual({
        checkedAt: FIRST_CHECK,
      });
      await service.checkSites();

      expect(service.findStatus()).toMatchObject({
        blockers: [],
        siteCheck: null,
      });
      expect(pushes).toHaveLength(2);
    });

    it('tells the owner of the new check though the site is still down', async () => {
      leaderSaysNow = { ...site, checkedAt: SECOND_CHECK };
      await service.checkSites();

      expect(service.findStatus().blockers).toHaveLength(1);
      expect(service.findStatus().siteCheck).toEqual({
        checkedAt: SECOND_CHECK,
      });
      expect(pushes).toHaveLength(2);
    });

    it('looks again after a refresh that read the sites before the check', async () => {
      let finishHostRead: () => void = () => undefined;
      vi.spyOn(path, 'readHostReadiness').mockReturnValueOnce(
        new Promise((resolve) => {
          finishHostRead = () => resolve(path.readiness);
        }),
      );
      const refreshUnderWay = service.refresh();
      const checked = service.checkSites();
      finishHostRead();
      await Promise.all([refreshUnderWay, checked]);

      expect(service.findStatus().blockers).toEqual([]);
      expect(path.readHostReadiness).toHaveBeenCalledTimes(2);
    });

    it('reads nothing on the machine either when the check came too soon', async () => {
      isCheckTooSoon = true;
      const readHost = vi.spyOn(path, 'readHostReadiness');
      await service.checkSites();

      expect(readHost).not.toHaveBeenCalled();
      expect(service.findStatus().siteCheck).toEqual({
        checkedAt: FIRST_CHECK,
      });
    });
  });

  it('never shows its owner a mismatch that is gone on the next read', async () => {
    await service.refresh();
    path.problem =
      'Packages does not match the hash the signed Release gives for it.';
    clock.advanceMilliseconds(READ_INTERVAL_MILLISECONDS);
    await service.refresh();
    expect(service.findStatus().release).toMatchObject({
      available: OFFERED,
      sourceProblem: null,
    });

    path.problem = null;
    path.available = { ...OFFERED, version: '0.7.0' };
    clock.advanceMilliseconds(TICK_MILLISECONDS);
    await service.refresh();
    expect(service.findStatus().release).toMatchObject({
      available: { version: '0.7.0' },
      sourceProblem: null,
    });
    expect(pushes).toHaveLength(2);
  });

  it('names what holds the upgrade up: the host, the release, then each site', async () => {
    path.readiness.refusals = [refuseUpgradeAsUnavailable('A light is on.')];
    path.available = { ...OFFERED, notReadyReason: 'Not staged.' };
    site = { ...SERVED, hubContract: '1.0' };
    await service.refresh();

    expect(service.findStatus().blockers).toEqual([
      'A light is on.',
      'Not staged.',
      '0.6.0 drops hub contract 1.0, and Taldain still reports 1.0: upgrade Taldain first.',
    ]);
  });

  it('says nothing is in the way of an upgrade it does not offer', async () => {
    path.available = { ...OFFERED, version: '0.5.0' };
    site = { ...SERVED, reach: 'unreachable' };
    await service.refresh();

    expect(service.findStatus().blockers).toEqual([]);
  });

  it('refuses to move when nothing newer is offered', async () => {
    path.available = { ...OFFERED, version: '0.5.0' };
    await service.refresh();

    await expect(service.requestUpgrade('0.5.0')).rejects.toThrow(
      'This hub is offered no newer release, so it cannot move to 0.5.0.',
    );
    expect(path.requested).toEqual([]);
  });

  describe('at the press', () => {
    beforeEach(() => service.refresh());

    it('asks for the offered release', async () => {
      expect(await service.requestUpgrade('0.6.0')).toEqual({
        request: null,
        release: '0.6.0',
        requestedAt: NOW.toISOString(),
        unitRequest: null,
      });
      expect(path.requested).toEqual(['0.6.0']);
    });

    it.each([
      ['another release', '0.7.0', 'This hub is offered 0.6.0, not 0.7.0.'],
      ['an older one', '0.4.0', 'This hub is offered 0.6.0, not 0.4.0.'],
    ])('refuses %s', async (_case, version, message) => {
      const refusal = await catchLaterRefusal(service.requestUpgrade(version));

      expect(refusal.code).toBe(ApiErrorCode.UpgradeNotOffered);
      expect(refusal.message).toBe(message);
      expect(path.requested).toEqual([]);
    });

    it.each([
      ['dropped back to a contract it drops', { hubContract: '1.0' }],
      ['stopped answering', { reach: 'unreachable' as const }],
    ])(
      'asks every site again, and refuses when one has %s since the last read',
      async (_case, change) => {
        leaderSaysNow = { ...SERVED, ...change };
        expect(service.findStatus().blockers).toEqual([]);

        const refusal = await catchLaterRefusal(
          service.requestUpgrade('0.6.0'),
        );
        expect(refusal.code).toBe(ApiErrorCode.UpgradeBlockedBySites);
        expect(refusal.message).toContain('Taldain');
        expect(path.requested).toEqual([]);
      },
    );

    it('goes ahead once a site that was behind has caught up, before the next read says so', async () => {
      site = { ...SERVED, hubContract: '1.0' };
      await service.refresh();
      expect(service.findStatus().blockers).toHaveLength(1);

      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0']);
    });

    it('refuses with the host’s own reason', async () => {
      path.readiness.refusals = [refuseUpgradeAsUnavailable('A light is on.')];

      await expect(service.requestUpgrade('0.6.0')).rejects.toThrow(
        'A light is on.',
      );
      expect(path.requested).toEqual([]);
    });

    it('refuses a release that is not ready, until it is', async () => {
      path.available = { ...OFFERED, notReadyReason: 'Not staged.' };
      clock.advanceMilliseconds(READ_INTERVAL_MILLISECONDS);
      await service.refresh();
      await expect(service.requestUpgrade('0.6.0')).rejects.toThrow(
        'Not staged.',
      );
      expect(path.requested).toEqual([]);

      path.available = OFFERED;
      clock.advanceMilliseconds(READ_INTERVAL_MILLISECONDS);
      await service.refresh();
      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0']);
    });

    it('takes back a request nobody took, says so, and takes the next press', async () => {
      path.outcome = {
        ...INSTALLING,
        state: 'installed',
        release: '0.5.0',
        updatedAt: '2026-12-20T12:00:00Z',
      };
      const { requestedAt } = await service.requestUpgrade('0.6.0');
      path.waiting = { request: null, release: '0.6.0', requestedAt };
      clock.advanceMilliseconds(TAKEN_BACK_AFTER_MILLISECONDS - 1);
      await vi.waitFor(async () => {
        await service.refresh();
        expect(service.findStatus().release?.pendingUpgrade).toEqual(
          path.waiting,
        );
      });
      expect(path.waiting).not.toBeNull();

      clock.advanceMilliseconds(1);
      await service.refresh();
      expect(service.findStatus().release).toMatchObject({
        pendingUpgrade: null,
        lastUpgrade: {
          release: '0.6.0',
          state: 'failed',
          reason: 'Nobody took it.',
        },
      });

      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0', '0.6.0']);
      expect(service.findStatus().release?.lastUpgrade?.release).toBe('0.5.0');
    });

    it('refuses a second press while the first is taken but not yet answered', async () => {
      await service.requestUpgrade('0.6.0');
      const refusal = await catchLaterRefusal(service.requestUpgrade('0.6.0'));
      expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);

      path.outcome = { ...INSTALLING, state: 'rolled-back' };
      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0', '0.6.0']);
    });

    it('takes another press once a request that was taken has gone unanswered too long', async () => {
      await service.requestUpgrade('0.6.0');
      clock.advanceMilliseconds(NEVER_TAKEN_AFTER_MILLISECONDS);
      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0', '0.6.0']);
    });

    it('refuses while an upgrade installs, but not for one a power cut left behind', async () => {
      path.outcome = { ...INSTALLING };
      const refusal = await catchLaterRefusal(service.requestUpgrade('0.6.0'));
      expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);

      path.outcome.updatedAt = '2026-12-26T12:00:00Z';
      await service.requestUpgrade('0.6.0');
      expect(path.requested).toEqual(['0.6.0']);
    });
  });

  it('passes a Sync now on', () => {
    expect(service.requestSyncNow()).toEqual({
      requestedAt: NOW.toISOString(),
    });
    expect(path.requested).toEqual(['sync']);
  });
});
