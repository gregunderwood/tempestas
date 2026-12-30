import { expect, test, type Page } from '@playwright/test';
import {
  HUB_LIVE_EVENTS,
  HUB_LIVE_SOCKET_PATH,
  HUB_PAGE_PATHS,
  type HubPerson,
  type HubSystemStatus,
} from '@tempestas/domain';
import {
  buildHubOnControllerStatus,
  buildHubSites,
  buildHubSystemStatus,
  buildRolledBackHubStatus,
  buildSiteBlockedHubStatus,
  buildTakenBackHubStatus,
  CONTROLLER_ON_MACHINE_CAUTION,
  HOST_BLOCKER,
  HUB_OWNER,
  HUB_VIEWER,
  OFFERED_HUB_RELEASE,
  OLD_CONTRACT_BLOCKER,
  ROLLED_BACK_REASON,
  SILENT_SITE_BLOCKER,
  TAKEN_BACK_REASON,
} from '../fixtures/hub';
import { installFakeSocket } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';

const HUB_SOCKET_URLS = new RegExp(HUB_LIVE_SOCKET_PATH);
const SYSTEM_FOLDER = 'dist/showcase/hub-system-page-states';
const SITES_FOLDER = 'dist/showcase/hub-sites-system-link';

interface SystemPageState {
  status: HubSystemStatus;
  shows: string;
  /** Pressed once the page shows it, and never answered. */
  pressed?: string;
}

const NOW = new Date();

const SYSTEM_STATES: Readonly<Record<string, SystemPageState>> = {
  'up-to-date': {
    status: buildHubSystemStatus(NOW, {
      runningVersion: OFFERED_HUB_RELEASE,
      isNewerAvailable: false,
    }),
    shows: 'This hub is up to date',
  },
  'release-available': {
    status: buildHubSystemStatus(NOW),
    shows: `${OFFERED_HUB_RELEASE} is available`,
  },
  'blocked-by-old-site': {
    status: buildSiteBlockedHubStatus(NOW, OLD_CONTRACT_BLOCKER),
    shows: OLD_CONTRACT_BLOCKER,
  },
  'blocked-by-silent-site': {
    status: buildSiteBlockedHubStatus(NOW, SILENT_SITE_BLOCKER),
    shows: SILENT_SITE_BLOCKER,
  },
  'checking-sites': {
    status: buildSiteBlockedHubStatus(NOW, SILENT_SITE_BLOCKER),
    shows: SILENT_SITE_BLOCKER,
    pressed: 'Check again',
  },
  'blocked-by-host': {
    status: { ...buildHubSystemStatus(NOW), blockers: [HOST_BLOCKER] },
    shows: HOST_BLOCKER,
  },
  'rolled-back': {
    status: buildRolledBackHubStatus(NOW),
    shows: ROLLED_BACK_REASON,
  },
  'on-a-controller': {
    status: buildHubOnControllerStatus(NOW),
    shows: CONTROLLER_ON_MACHINE_CAUTION,
  },
  'request-taken-back': {
    status: buildTakenBackHubStatus(NOW),
    shows: TAKEN_BACK_REASON,
  },
};

async function signInAs(page: Page, person: HubPerson): Promise<void> {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: person }),
  );
  await page.route('**/api/sites', (route) =>
    route.fulfill({ json: buildHubSites(NOW) }),
  );
}

async function openSystemPage(
  page: Page,
  { status, shows, pressed }: SystemPageState,
): Promise<void> {
  await signInAs(page, HUB_OWNER);
  await installFakeSocket(page, HUB_SOCKET_URLS, [
    { event: HUB_LIVE_EVENTS.system, payload: status },
  ]);
  await page.goto(HUB_PAGE_PATHS.system);
  await expect(page.locator('hub-system-page')).toContainText(shows);
  if (pressed) {
    await page.route('**/api/system/check-sites', () => undefined);
    await page.getByRole('button', { name: pressed }).click();
  }
}

async function openSitesPage(page: Page, person: HubPerson): Promise<void> {
  await signInAs(page, person);
  await installFakeSocket(page, HUB_SOCKET_URLS, [
    { event: HUB_LIVE_EVENTS.sites, payload: buildHubSites(NOW) },
  ]);
  await page.goto(HUB_PAGE_PATHS.sites);
  await expect(page.getByRole('list', { name: 'Sites' })).toContainText(
    'up to date',
  );
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(formFactorName, () => {
    test.use(formFactor);

    for (const [stateName, state] of Object.entries(SYSTEM_STATES)) {
      test(`system, ${stateName}`, async ({ page }) => {
        await openSystemPage(page, state);
        await shootFullPage(
          page,
          readScreenshotsFolder(SYSTEM_FOLDER),
          `system-${stateName}-${formFactorName}`,
        );
      });
    }

    for (const [personName, person] of Object.entries({
      owner: HUB_OWNER,
      viewer: HUB_VIEWER,
    })) {
      test(`sites, ${personName}`, async ({ page }) => {
        await openSitesPage(page, person);
        await shootFullPage(
          page,
          readScreenshotsFolder(SITES_FOLDER),
          `sites-${personName}-${formFactorName}`,
        );
      });
    }
  });
}
