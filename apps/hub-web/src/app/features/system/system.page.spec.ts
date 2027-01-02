import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  HubSystemStatus,
  ReleaseStatus,
  UpgradeOutcome,
} from '@tempestas/domain';
import { Subject } from 'rxjs';
import type { LiveFeedEvent } from '../../core/hub-live.service';
import { HubSystemService } from '../../core/hub-system.service';
import { SystemPage } from './system.page';

const PRESSED_AT = '2026-12-26T16:00:00.000Z';

const RELEASE: ReleaseStatus = {
  runningVersion: '0.5.0',
  available: {
    version: '0.6.0',
    signedAt: PRESSED_AT,
    notes: '## tempestas 0.6.0\n\nThe hub upgrades itself.',
    packages: [],
    hubContractRange: { major: 1, oldestMinor: 1, newestMinor: 1 },
  },
  isNewerAvailable: true,
  sourceProblem: null,
  readAt: null,
  mirrorSync: null,
  lastUpgrade: null,
  isUpgradeRunning: false,
  pendingUpgrade: null,
  upgradeUnit: null,
  unitFirstUpgrade: null,
};

function outcomeOf(
  state: UpgradeOutcome['state'],
  reason = '',
): UpgradeOutcome {
  return {
    request: null,
    release: '0.6.0',
    package: null,
    version: null,
    state,
    reason,
    packages: [],
    updatedAt: '2026-12-26T16:00:05Z',
  };
}

describe('the hub’s System page', () => {
  let feed: Subject<LiveFeedEvent<HubSystemStatus>>;
  let fixture: ComponentFixture<SystemPage>;
  let page: HTMLElement;
  const system = {
    watchStatus: vi.fn(),
    requestUpgrade: vi.fn(),
    requestSyncNow: vi.fn(),
    requestSiteCheck: vi.fn(),
  };

  beforeEach(async () => {
    feed = new Subject();
    system.watchStatus.mockReset().mockReturnValue(feed);
    system.requestUpgrade.mockReset().mockResolvedValue({
      request: null,
      release: '0.6.0',
      requestedAt: PRESSED_AT,
      unitRequest: null,
    });
    system.requestSyncNow
      .mockReset()
      .mockResolvedValue({ requestedAt: PRESSED_AT });
    system.requestSiteCheck.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: HubSystemService, useValue: system },
      ],
    });
    fixture = TestBed.createComponent(SystemPage);
    page = fixture.nativeElement;
    await fixture.whenStable();
  });

  async function push(
    release: Partial<ReleaseStatus> = {},
    status: Partial<HubSystemStatus> = {},
  ): Promise<void> {
    feed.next({
      kind: 'pushed',
      payload: {
        upgrader: 'nuwa',
        release: { ...RELEASE, ...release },
        blockers: [],
        siteCheck: null,
        caution: null,
        ...status,
      },
    });
    await fixture.whenStable();
  }

  function text(): string {
    return page.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  }

  function findButton(name: string): HTMLButtonElement | undefined {
    return [...page.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === name,
    );
  }

  async function press(name: string): Promise<void> {
    findButton(name)?.click();
    await fixture.whenStable();
  }

  async function confirmUpgrade(): Promise<void> {
    await press('Upgrade to 0.6.0');
    await press('Upgrade to 0.6.0');
  }

  it('waits for the hub’s first read', () => {
    expect(text()).toContain(
      'Waiting for the hub to read which release it can move to.',
    );
  });

  it('says an up-to-date hub is, and offers nothing', async () => {
    await push({
      runningVersion: '0.6.0',
      isNewerAvailable: false,
    });

    expect(text()).toContain('This hub runs 0.6.0');
    expect(text()).toContain('This hub is up to date');
    expect(findButton('Upgrade to 0.6.0')).toBeUndefined();
  });

  it('asks before it upgrades, then follows it across the restart', async () => {
    await push();
    await press('Upgrade to 0.6.0');
    expect(text()).toContain('Upgrade this hub to 0.6.0 now?');
    expect(system.requestUpgrade).not.toHaveBeenCalled();

    await press('Upgrade to 0.6.0');
    expect(system.requestUpgrade).toHaveBeenCalledExactlyOnceWith('0.6.0');
    expect(text()).toContain('waiting for the hub’s host to take it');
    expect(findButton('Upgrade to 0.6.0')).toBeUndefined();

    await push({ lastUpgrade: outcomeOf('installing') });
    expect(text()).toContain('Installing 0.6.0');

    feed.next({ kind: 'interrupted' });
    await fixture.whenStable();
    expect(text()).toContain('The hub is restarting onto 0.6.0');
    expect(page.querySelector('[role="alert"]')).toBeNull();

    await push({
      runningVersion: '0.6.0',
      isNewerAvailable: false,
      lastUpgrade: outcomeOf('installed'),
    });
    expect(text()).toContain('Installed 0.6.0, was 0.5.0');
  });

  it('names every site that holds it up, and cannot be pressed', async () => {
    const blockers = [
      '0.6.0 drops hub contract 1.0, and Old barn still reports 1.0: upgrade Old barn first.',
      'The hub cannot reach Far field, so it cannot tell whether 0.6.0 still serves it: bring Far field back first.',
    ];
    await push({}, { blockers });

    expect(
      [...page.querySelectorAll('.blocked li')].map((item) => item.textContent),
    ).toEqual(blockers);
    expect(findButton('Upgrade to 0.6.0')?.disabled).toBe(true);

    await push();
    expect(findButton('Upgrade to 0.6.0')?.disabled).toBe(false);
  });

  describe('while a site holds it up', () => {
    const CHECKED_AT = new Date(2026, 11, 26, 9, 5, 7).toISOString();
    const blockers = ['The hub cannot reach Far field.'];

    it('says when the site was last checked, and looks again at a press, once at a time', async () => {
      let finishCheck: () => void = () => undefined;
      system.requestSiteCheck.mockReturnValue(
        new Promise<void>((resolve) => {
          finishCheck = resolve;
        }),
      );
      await push({}, { blockers, siteCheck: { checkedAt: CHECKED_AT } });
      expect(text()).toContain('Last checked Dec 26, 09:05:07');

      await press('Check again');
      await press('Checking…');
      expect(findButton('Checking…')?.disabled).toBe(true);
      expect(system.requestSiteCheck).toHaveBeenCalledTimes(1);

      finishCheck();
      await vi.waitFor(() =>
        expect(findButton('Check again')?.disabled).toBe(false),
      );

      await push();
      expect(findButton('Check again')).toBeUndefined();
      expect(findButton('Upgrade to 0.6.0')?.disabled).toBe(false);
    });

    it('names no time for a site the hub has never read', async () => {
      await push({}, { blockers, siteCheck: { checkedAt: null } });

      expect(findButton('Check again')).toBeDefined();
      expect(text()).not.toContain('Last checked');
    });

    it('says why a check failed, and lets the owner press again', async () => {
      system.requestSiteCheck.mockRejectedValue(
        new HttpErrorResponse({ status: 500, error: { message: 'No.' } }),
      );
      await push({}, { blockers, siteCheck: { checkedAt: CHECKED_AT } });
      await press('Check again');

      expect(page.querySelector('[role="alert"]')).not.toBeNull();
      expect(findButton('Check again')?.disabled).toBe(false);
    });

    it('offers no press while the hub cannot be reached', async () => {
      await push({}, { blockers, siteCheck: { checkedAt: CHECKED_AT } });
      feed.next({ kind: 'interrupted' });
      await fixture.whenStable();

      expect(findButton('Check again')?.disabled).toBe(true);
    });
  });

  it('offers no check for a reason that is not about a site', async () => {
    await push({}, { blockers: ['A light is on.'] });

    expect(text()).toContain('A light is on.');
    expect(findButton('Check again')).toBeUndefined();
  });

  it('offers no check on the word of an older hub, which says nothing of one', async () => {
    await push({}, { blockers: ['Old barn first.'], siteCheck: undefined });

    expect(text()).toContain('Old barn first.');
    expect(findButton('Check again')).toBeUndefined();
  });

  it('shows the hub’s own refusal, and lets the owner try again', async () => {
    system.requestUpgrade.mockRejectedValue(
      new HttpErrorResponse({
        status: 409,
        error: { code: 'UPGRADE_BLOCKED_BY_SITES', message: 'Old barn first.' },
      }),
    );
    await push();
    await confirmUpgrade();

    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Old barn first.',
    );
    expect(findButton('Upgrade to 0.6.0')?.disabled).toBe(false);
  });

  it('says why the host put the old release back', async () => {
    await push({
      lastUpgrade: outcomeOf(
        'rolled-back',
        'The release never became healthy.',
      ),
    });

    expect(text()).toContain(
      '0.6.0 did not come up, so the hub’s host put the release before it back:',
    );
    expect(text()).toContain('The release never became healthy.');
    expect(text()).toContain('This hub still runs 0.5.0.');
  });

  it('says a request nobody took was taken back, and lets the owner press again', async () => {
    await push();
    await confirmUpgrade();
    await push({
      lastUpgrade: outcomeOf('failed', 'The hub took the request back.'),
    });

    expect(text()).toContain(
      'Upgrading to 0.6.0 failed: The hub took the request back.',
    );
    await confirmUpgrade();
    expect(system.requestUpgrade).toHaveBeenCalledTimes(2);
  });

  it('puts what holds the upgrade up, and the button, above the release notes', async () => {
    await push({}, { blockers: ['Old barn first.'] });

    const words = text();
    expect(words.indexOf('Old barn first.')).toBeLessThan(
      words.indexOf('Upgrade to 0.6.0'),
    );
    expect(words.indexOf('Upgrade to 0.6.0')).toBeLessThan(
      words.indexOf('The hub upgrades itself.'),
    );
  });

  it('says it is no longer live, and offers no press, while the hub cannot be reached', async () => {
    await push();
    feed.next({ kind: 'interrupted' });
    await fixture.whenStable();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'This page is not updating',
    );
    expect(findButton('Upgrade to 0.6.0')?.disabled).toBe(true);

    feed.error(new Error('ended'));
    await fixture.whenStable();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Sign in again',
    );
  });

  it('shows the mirror only on a machine, and waits for the sync it asked for', async () => {
    await push();
    expect(findButton('Sync now')).toBeUndefined();

    const onMachine: Partial<HubSystemStatus> = {
      upgrader: 'tempestas-upgrade',
      caution: 'This machine also runs the controller.',
    };
    await push({}, onMachine);
    expect(text()).toContain('This machine also runs the controller.');
    await press('Sync now');
    expect(system.requestSyncNow).toHaveBeenCalledTimes(1);
    expect(findButton('Sync now')?.disabled).toBe(true);

    await push(
      {
        mirrorSync: {
          outcome: 'synced',
          message: 'Serving v0.6.0.',
          attemptedAt: '2026-12-26T16:00:02Z',
          lastSyncedAt: '2026-12-26T16:00:02Z',
        },
      },
      onMachine,
    );
    expect(findButton('Sync now')?.disabled).toBe(false);
    expect(text()).toContain('Serving v0.6.0.');
  });
});
