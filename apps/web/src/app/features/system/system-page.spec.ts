import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import {
  DeviceRole,
  type AvailableRelease,
  type Device,
  type HubSiteContext,
  type ReleaseStatus,
  type SystemStatus,
  type UpgradeAccepted,
  type UpgradeOutcome,
  type UpgradeRequest,
} from '@tempestas/domain';
import {
  OLD_UNIT_REFUSAL_WORDS,
  UNIT_PREDATES_RELEASE_REQUESTS_REASON,
} from '@tempestas/system-upgrade';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { RealtimeService } from '../../core/realtime.service';
import { createFakeRealtime } from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import { device } from '../zones/zone-fixtures';
import { SystemPage } from './system-page';
import {
  FOLLOWER_RESTART_NOTICE,
  LEADER_FAIL_SAFE_WARNING,
  THROUGH_HUB_NOTICE,
  UNIT_FIRST_NOTICE,
} from './system-words';

const REQUEST_ID = 'system-7f3c';
const UNIT_REQUEST_ID = `${REQUEST_ID}-unit`;
// Shaped as GitHub generates a release's notes.
const GITHUB_NOTES = [
  "## What's Changed",
  '* feat(web): a System page by @example-owner in https://github.com/example/tempestas/pull/416',
  '* fix(upgrade): the unit first by @example-owner in https://github.com/example/tempestas/pull/418',
  '',
  '**Full Changelog**: https://github.com/example/tempestas/compare/v0.4.0...v0.5.0',
].join('\n');
const NOW = '2026-12-23T20:00:00.000Z';

const HUB_CONTEXT: HubSiteContext = {
  site: { slug: 'greenhouse', displayName: 'Greenhouse' },
  allSitesAddress: 'https://tempestas.app/sites',
  otherSites: [],
};

function releaseOf(overrides: Partial<ReleaseStatus> = {}): ReleaseStatus {
  return {
    runningVersion: '0.4.0',
    available: {
      version: '0.5.0',
      signedAt: NOW,
      notes: '## tempestas 0.5.0\n\nA System page.',
      packages: [{ name: 'tempestas-server', version: '0.5.0' }],
      hubContractRange: null,
    },
    isNewerAvailable: true,
    sourceProblem: null,
    readAt: NOW,
    mirrorSync: {
      outcome: 'synced',
      message: 'Serving v0.5.0.',
      attemptedAt: NOW,
      lastSyncedAt: NOW,
    },
    lastUpgrade: null,
    isUpgradeRunning: false,
    pendingUpgrade: null,
    upgradeUnit: null,
    unitFirstUpgrade: null,
    ...overrides,
  };
}

function availableWithNotes(notes: string): AvailableRelease {
  return {
    version: '0.5.0',
    signedAt: NOW,
    notes,
    packages: [{ name: 'tempestas-server', version: '0.5.0' }],
    hubContractRange: null,
  };
}

function statusOf(
  release: ReleaseStatus | null,
  isLeading = true,
): SystemStatus {
  return {
    at: NOW,
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors: [],
    staleControls: [],
    stuckOnControls: [],
    nodesOnline: 2,
    nodesTotal: 2,
    nodesPending: 0,
    isLeading,
    lastEvaluationAt: NOW,
    release,
    sentAt: NOW,
  };
}

function outcomeOf(overrides: Partial<UpgradeOutcome>): UpgradeOutcome {
  return {
    request: REQUEST_ID,
    release: '0.5.0',
    package: null,
    version: null,
    state: 'installing',
    reason: '',
    packages: [
      {
        package: 'tempestas-server',
        previousVersion: '0.4.0',
        version: '0.5.0',
        installedVersion: null,
      },
    ],
    updatedAt: NOW,
    ...overrides,
  };
}

function lights(overrides: Partial<Device> = {}): Device {
  return device({
    id: 'd-lights',
    name: 'Grow lights',
    role: DeviceRole.Lights,
    ...overrides,
  });
}

interface Setup {
  release?: ReleaseStatus | null;
  isLeading?: boolean;
  devices?: Device[];
  hubContext?: HubSiteContext | null;
}

function renderSystemPage(setup: Setup = {}) {
  const realtime = createFakeRealtime({
    status: signal(
      statusOf(
        setup.release === undefined ? releaseOf() : setup.release,
        setup.isLeading,
      ),
    ),
  });
  const upgradeAnswers = new Subject<UpgradeAccepted>();
  const requests: UpgradeRequest[] = [];
  const requestedReleases: string[] = [];
  let syncNowRequests = 0;
  TestBed.configureTestingModule({
    imports: [SystemPage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ApiService,
        useValue: {
          fetchDevices: () => of(setup.devices ?? []),
          requestUpgrade: (request: UpgradeRequest) => {
            requests.push(request);
            requestedReleases.push(request.release);
            return upgradeAnswers;
          },
          requestSyncNow: () => {
            syncNowRequests += 1;
            return of({ requestedAt: NOW });
          },
        },
      },
      { provide: RealtimeService, useValue: realtime },
      {
        provide: HubContextService,
        useValue: { context: signal(setup.hubContext ?? null).asReadonly() },
      },
    ],
  });
  const fixture = TestBed.createComponent(SystemPage);
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  render();
  const page = fixture.nativeElement as HTMLElement;
  return {
    page,
    requestedReleases,
    requests,
    syncNowCount: () => syncNowRequests,
    press(buttonText: string): void {
      findButton(page, buttonText).click();
      render();
    },
    accept(requestedAt = NOW, unitRequest: string | null = null): void {
      upgradeAnswers.next({
        request: REQUEST_ID,
        release: '0.5.0',
        requestedAt,
        unitRequest,
      });
      render();
    },
    push(release: ReleaseStatus): void {
      realtime.status.set(statusOf(release, setup.isLeading));
      render();
    },
    setConnected(isConnected: boolean): void {
      realtime.connected.set(isConnected);
      render();
    },
    buttonLabels(): string[] {
      return [...page.querySelectorAll('button')].map(
        (button) => button.textContent?.trim() ?? '',
      );
    },
  };
}

describe('SystemPage', () => {
  it('shows what the machine runs, the newer release with its notes, and the mirror’s last sync', () => {
    const { page, buttonLabels } = renderSystemPage();

    expect(page.textContent).toContain('This controller runs 0.4.0');
    expect(page.textContent).toContain('0.5.0 is available.');
    expect(page.querySelector('.notes__text')?.textContent?.trim()).toBe(
      'A System page.',
    );
    expect(page.textContent).toContain('Serving v0.5.0.');
    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
  });

  it('links the Hardware page and the by-hand rollback steps, with no rollback button', () => {
    const { page, buttonLabels } = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({ state: 'failed', reason: 'E: broken' }),
      }),
    });

    expect(page.querySelector('a[href="/nodes"]')).not.toBeNull();
    expect(
      page.querySelector('a[href*="Packages.md#updating-it"]'),
    ).not.toBeNull();
    expect(buttonLabels().some((label) => /roll/i.test(label))).toBe(false);
  });

  it('says the machine is up to date and offers only Sync now when nothing is newer', () => {
    const { page, buttonLabels } = renderSystemPage({
      release: releaseOf({ isNewerAvailable: false, runningVersion: '0.5.0' }),
    });

    expect(page.textContent).toContain('This controller is up to date');
    expect(buttonLabels()).toEqual(['Sync now']);
  });

  it('warns on the leader that relays go to their fail-safe levels, and asks before it sends', () => {
    const { page, press, requestedReleases } = renderSystemPage();

    expect(page.textContent).toContain(LEADER_FAIL_SAFE_WARNING);
    press('Upgrade to 0.5.0');
    expect(page.textContent).toContain('Upgrade this controller to 0.5.0 now?');
    expect(requestedReleases).toEqual([]);
    press('Upgrade to 0.5.0');
    expect(requestedReleases).toEqual(['0.5.0']);
  });

  it('warns a follower only of its own restart', () => {
    const { page } = renderSystemPage({ isLeading: false });

    expect(page.textContent).toContain(FOLLOWER_RESTART_NOTICE);
    expect(page.textContent).not.toContain(LEADER_FAIL_SAFE_WARNING);
  });

  it('sends nothing when the question is called off', () => {
    const { press, buttonLabels, requestedReleases } = renderSystemPage();

    press('Upgrade to 0.5.0');
    press('Cancel');

    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
    expect(requestedReleases).toEqual([]);
  });

  it('refuses while a lights device is on, naming it and why', () => {
    const { page, buttonLabels } = renderSystemPage({
      devices: [lights({ isOn: true })],
    });

    expect(findButton(page, 'Upgrade to 0.5.0').disabled).toBe(true);
    expect(page.textContent).toContain('Grow lights is on.');
    expect(page.textContent).toContain('about 15 minutes to restrike');
    expect(buttonLabels()).toContain('Sync now');
  });

  it('through the hub shows the version and release, with no Upgrade or Sync now', () => {
    const { page, buttonLabels } = renderSystemPage({
      hubContext: HUB_CONTEXT,
    });

    expect(page.textContent).toContain('This controller runs 0.4.0');
    expect(page.textContent).toContain('0.5.0 is available.');
    expect(page.textContent).toContain(THROUGH_HUB_NOTICE);
    expect(buttonLabels()).toEqual([]);
  });

  it('follows the upgrade through the restart to the outcome, without reloading', () => {
    const rendered = renderSystemPage();
    rendered.press('Upgrade to 0.5.0');
    rendered.press('Upgrade to 0.5.0');
    rendered.accept();
    expect(rendered.page.textContent).toContain('waiting for the upgrade unit');

    rendered.push(releaseOf({ lastUpgrade: outcomeOf({}) }));
    expect(rendered.page.textContent).toContain('Installing 0.5.0');
    expect(rendered.buttonLabels()).toEqual(['Sync now']);

    rendered.setConnected(false);
    expect(rendered.page.textContent).toContain(
      'The server is restarting onto 0.5.0',
    );

    rendered.setConnected(true);
    expect(rendered.page.textContent).toContain('Reconnecting to the server');

    rendered.push(
      releaseOf({
        runningVersion: '0.5.0',
        isNewerAvailable: false,
        lastUpgrade: outcomeOf({ state: 'installed' }),
      }),
    );
    expect(rendered.page.textContent).toContain('Installed 0.5.0, was 0.4.0');
  });

  it('keeps notes whose first heading does not name the release whole', () => {
    const notes = '## What changed\n\nA System page.';
    const { page } = renderSystemPage({
      release: releaseOf({
        available: availableWithNotes(notes),
      }),
    });

    expect(page.querySelector('.notes__text h4')?.textContent?.trim()).toBe(
      'What changed',
    );
    expect(page.querySelector('.notes__text p')?.textContent?.trim()).toBe(
      'A System page.',
    );
  });

  it('renders GitHub’s markdown notes as formatted text, not raw markdown', () => {
    const { page } = renderSystemPage({
      release: releaseOf({
        available: availableWithNotes(GITHUB_NOTES),
      }),
    });
    const notes = page.querySelector('.notes__text') as HTMLElement;

    expect(notes.querySelector('h4')?.textContent?.trim()).toBe(
      "What's Changed",
    );
    expect(notes.querySelectorAll('li')).toHaveLength(2);
    expect(notes.querySelector('strong')?.textContent).toBe('Full Changelog');
    expect(notes.querySelector('p:last-of-type')?.textContent?.trim()).toBe(
      'Full Changelog: https://github.com/example/tempestas/compare/v0.4.0...v0.5.0',
    );
    expect(
      notes.querySelector(
        'a[href="https://github.com/example/tempestas/compare/v0.4.0...v0.5.0"]',
      ),
    ).not.toBeNull();
    expect(notes.textContent).not.toMatch(/##|\*\*|^\s*\*/m);
  });

  it('keeps any HTML in the unsigned notes as text, and links only http(s) addresses', () => {
    const notes =
      '<img src="x" onerror="alert(1)"> and [a link](javascript:alert(1)) <script>alert(2)</script>';
    const { page } = renderSystemPage({
      release: releaseOf({
        available: availableWithNotes(notes),
      }),
    });
    const rendered = page.querySelector('.notes__text') as HTMLElement;

    expect(rendered.querySelector('img, script')).toBeNull();
    expect(rendered.querySelector('a')).toBeNull();
    expect(rendered.textContent).toContain('<img src="x" onerror="alert(1)">');
    expect(rendered.textContent).toContain('a link');
  });

  it('explains a release request refused by a unit older than release requests, with one button that upgrades the unit first', () => {
    const rendered = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({
          state: 'refused',
          release: null,
          reason: UNIT_PREDATES_RELEASE_REQUESTS_REASON,
          packages: [],
        }),
      }),
    });

    expect(rendered.page.textContent).toContain(OLD_UNIT_REFUSAL_WORDS);
    expect(rendered.page.querySelector('.last__reason')).toBeNull();
    expect(rendered.buttonLabels()).toEqual([
      'Upgrade the upgrade unit, then 0.5.0',
      'Sync now',
    ]);
    rendered.press('Upgrade the upgrade unit, then 0.5.0');
    rendered.press('Upgrade the upgrade unit, then 0.5.0');
    expect(rendered.requests).toEqual([
      { release: '0.5.0', shouldUpgradeUnitFirst: true },
    ]);
  });

  it('says the unit is upgraded first when the server knows it predates release requests', () => {
    const { page, buttonLabels } = renderSystemPage({
      release: releaseOf({
        upgradeUnit: { version: '0.4.0', predatesReleaseRequests: true },
      }),
    });

    expect(page.textContent).toContain(UNIT_FIRST_NOTICE);
    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
  });

  it('follows an upgrade that upgrades the unit first, then the release, to its outcome', () => {
    const rendered = renderSystemPage({
      release: releaseOf({
        upgradeUnit: { version: '0.4.0', predatesReleaseRequests: true },
      }),
    });
    rendered.press('Upgrade to 0.5.0');
    rendered.press('Upgrade to 0.5.0');
    rendered.accept(NOW, UNIT_REQUEST_ID);
    expect(rendered.page.textContent).toContain(
      'Upgrading the upgrade unit first',
    );

    const unitFirstUpgrade = {
      request: REQUEST_ID,
      release: '0.5.0',
      unitRequest: UNIT_REQUEST_ID,
      unitVersion: '0.5.0',
      heldReason: null,
      isReleaseRequested: false,
    };
    const unitStep = outcomeOf({
      request: UNIT_REQUEST_ID,
      release: null,
      package: 'tempestas-upgrade',
      version: '0.5.0',
      state: 'installed',
      packages: [],
    });
    rendered.push(releaseOf({ unitFirstUpgrade, lastUpgrade: unitStep }));
    expect(rendered.page.textContent).toContain(
      'Upgrading the upgrade unit first',
    );
    expect(rendered.buttonLabels()).toEqual(['Sync now']);

    rendered.push(
      releaseOf({
        pendingUpgrade: { request: REQUEST_ID, release: '0.5.0' },
        lastUpgrade: unitStep,
      }),
    );
    expect(rendered.page.textContent).toContain('waiting for the upgrade unit');

    rendered.push(releaseOf({ lastUpgrade: outcomeOf({}) }));
    expect(rendered.page.textContent).toContain('Installing 0.5.0');
    rendered.push(
      releaseOf({
        runningVersion: '0.5.0',
        isNewerAvailable: false,
        lastUpgrade: outcomeOf({ state: 'installed' }),
      }),
    );
    expect(rendered.page.textContent).toContain('Installed 0.5.0, was 0.4.0');
    expect(rendered.page.textContent).not.toContain('refused');
  });

  it('says why the release was held after the unit step, as a bad outcome', () => {
    const rendered = renderSystemPage();
    rendered.press('Upgrade to 0.5.0');
    rendered.press('Upgrade to 0.5.0');
    rendered.accept(NOW, UNIT_REQUEST_ID);

    rendered.push(
      releaseOf({
        unitFirstUpgrade: {
          request: REQUEST_ID,
          release: '0.5.0',
          unitRequest: UNIT_REQUEST_ID,
          unitVersion: '0.5.0',
          heldReason: 'Grow lights is on.',
          isReleaseRequested: false,
        },
      }),
    );

    expect(
      rendered.page.querySelector('.progress--bad')?.textContent,
    ).toContain(
      'The upgrade unit was upgraded, but 0.5.0 was not asked for: Grow lights is on.',
    );
  });

  it('keeps waiting for the unit when the machine’s clock is well behind the browser’s', () => {
    const rendered = renderSystemPage();
    rendered.press('Upgrade to 0.5.0');
    rendered.press('Upgrade to 0.5.0');
    const tenMinutesBehind = new Date(Date.now() - 10 * 60_000).toISOString();
    rendered.accept(tenMinutesBehind);

    rendered.push(releaseOf({}));

    expect(rendered.page.textContent).toContain('waiting for the upgrade unit');
    expect(rendered.page.textContent).not.toContain('never took the request');
  });

  it('leaves an installing the machine judges stale, whatever the browser’s clock says', () => {
    const { buttonLabels } = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({ updatedAt: new Date().toISOString() }),
        isUpgradeRunning: false,
      }),
    });

    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
  });

  it('shows apt’s reason and what the machine still runs after a failed upgrade', () => {
    const { page } = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({
          state: 'failed',
          reason: "E: Version '0.5.0' for 'tempestas-server' was not found",
        }),
      }),
    });

    expect(page.textContent).toContain('Upgrading to 0.5.0 failed:');
    expect(page.querySelector('.last__reason')?.textContent).toBe(
      "E: Version '0.5.0' for 'tempestas-server' was not found",
    );
    expect(page.textContent).toContain('This controller still runs 0.4.0.');
  });

  it('picks up an upgrade the unit is installing when the page opens part-way', () => {
    const { page, buttonLabels } = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({}),
        isUpgradeRunning: true,
      }),
    });

    expect(page.textContent).toContain('Installing 0.5.0');
    expect(buttonLabels()).toEqual(['Sync now']);
  });

  it('asks the mirror to sync and says it waits until a newer sync is recorded', () => {
    const rendered = renderSystemPage({
      release: releaseOf({
        mirrorSync: {
          outcome: 'synced',
          message: 'Serving v0.5.0.',
          attemptedAt: '2026-12-23T19:00:00Z',
          lastSyncedAt: '2026-12-23T19:00:00Z',
        },
      }),
    });

    rendered.press('Sync now');

    expect(rendered.syncNowCount()).toBe(1);
    expect(rendered.page.textContent).toContain('Asked the mirror to sync');
    rendered.push(releaseOf());
    expect(rendered.page.textContent).not.toContain('Asked the mirror to sync');
  });

  it('waits for the server before it says anything about releases', () => {
    const { page, buttonLabels } = renderSystemPage({ release: null });

    expect(page.textContent).toContain('Waiting for the server');
    expect(buttonLabels()).toEqual([]);
  });
});
