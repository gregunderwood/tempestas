import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import {
  DeviceRole,
  type Device,
  type HubSiteContext,
  type ReleaseStatus,
  type SystemStatus,
  type UpgradeAccepted,
  type UpgradeOutcome,
} from '@tempestas/domain';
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
} from './system-words';

const REQUEST_ID = 'system-7f3c';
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
    ...overrides,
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
          requestUpgrade: ({ release }: { release: string }) => {
            requestedReleases.push(release);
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
    syncNowCount: () => syncNowRequests,
    press(buttonText: string): void {
      findButton(page, buttonText).click();
      render();
    },
    accept(requestedAt = NOW): void {
      upgradeAnswers.next({
        request: REQUEST_ID,
        release: '0.5.0',
        requestedAt,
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
  it('shows what the box runs, the newer release with its notes, and the mirror’s last sync', () => {
    const { page, buttonLabels } = renderSystemPage();

    expect(page.textContent).toContain('This box runs 0.4.0');
    expect(page.textContent).toContain('0.5.0 is available.');
    expect(page.querySelector('.notes__text')?.textContent).toBe(
      'A System page.',
    );
    expect(page.textContent).toContain('Serving v0.5.0.');
    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
  });

  it('links the Nodes page and the by-hand rollback steps, with no rollback button', () => {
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

  it('says the box is up to date and offers only Sync now when nothing is newer', () => {
    const { page, buttonLabels } = renderSystemPage({
      release: releaseOf({ isNewerAvailable: false, runningVersion: '0.5.0' }),
    });

    expect(page.textContent).toContain('This box is up to date');
    expect(buttonLabels()).toEqual(['Sync now']);
  });

  it('warns on the leader that relays go to their fail-safe levels, and asks before it sends', () => {
    const { page, press, requestedReleases } = renderSystemPage();

    expect(page.textContent).toContain(LEADER_FAIL_SAFE_WARNING);
    press('Upgrade to 0.5.0');
    expect(page.textContent).toContain('Upgrade this box to 0.5.0 now?');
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

    expect(page.textContent).toContain('This box runs 0.4.0');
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
        available: { ...releaseOf().available!, notes },
      }),
    });

    expect(page.querySelector('.notes__text')?.textContent).toBe(notes);
  });

  it('keeps waiting for the unit when the box’s clock is well behind the browser’s', () => {
    const rendered = renderSystemPage();
    rendered.press('Upgrade to 0.5.0');
    rendered.press('Upgrade to 0.5.0');
    const tenMinutesBehind = new Date(Date.now() - 10 * 60_000).toISOString();
    rendered.accept(tenMinutesBehind);

    rendered.push(releaseOf({}));

    expect(rendered.page.textContent).toContain('waiting for the upgrade unit');
    expect(rendered.page.textContent).not.toContain('never took the request');
  });

  it('leaves an installing the box judges stale, whatever the browser’s clock says', () => {
    const { buttonLabels } = renderSystemPage({
      release: releaseOf({
        lastUpgrade: outcomeOf({ updatedAt: new Date().toISOString() }),
        isUpgradeRunning: false,
      }),
    });

    expect(buttonLabels()).toEqual(['Upgrade to 0.5.0', 'Sync now']);
  });

  it('shows apt’s reason and what the box still runs after a failed upgrade', () => {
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
    expect(page.textContent).toContain('This box still runs 0.4.0.');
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
