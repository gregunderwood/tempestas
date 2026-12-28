import { expect, test, type Page } from '@playwright/test';
import {
  HUB_LIVE_EVENTS,
  HUB_LIVE_SOCKET_PATH,
  HUB_PAGE_PATHS,
  type HubPerson,
  type HubSystemStatus,
} from '@tempestas/domain';
import {
  buildHubSites,
  buildHubSystemStatus,
  buildRolledBackHubStatus,
  buildTakenBackHubStatus,
  HUB_OWNER,
  HUB_VIEWER,
  OFFERED_HUB_RELEASE,
  ROLLED_BACK_REASON,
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
    status: {
      ...buildHubSystemStatus(NOW),
      blockers: [
        '0.6.0 drops hub contract 1.0, and Old barn still reports 1.0: upgrade Old barn first.',
      ],
    },
    shows: 'upgrade Old barn first',
  },
  'blocked-by-silent-site': {
    status: {
      ...buildHubSystemStatus(NOW),
      blockers: [
        'The hub cannot reach Far field, so it cannot tell whether 0.6.0 still serves it: bring Far field back first.',
      ],
    },
    shows: 'bring Far field back first',
  },
  'rolled-back': {
    status: buildRolledBackHubStatus(NOW),
    shows: ROLLED_BACK_REASON,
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
  { status, shows }: SystemPageState,
): Promise<void> {
  await signInAs(page, HUB_OWNER);
  await installFakeSocket(page, HUB_SOCKET_URLS, [
    { event: HUB_LIVE_EVENTS.system, payload: status },
  ]);
  await page.goto(HUB_PAGE_PATHS.system);
  await expect(page.locator('hub-system-page')).toContainText(shows);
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
