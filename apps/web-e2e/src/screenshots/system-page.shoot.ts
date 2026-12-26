import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS, type SystemStatus } from '@tempestas/domain';
import {
  FAILED_UPGRADE_REASON,
  HUB_SITE_CONTEXT,
  buildSystemStatus,
  buildSystemStatusAfterFailedUpgrade,
  buildSystemStatusAfterOldUnitRefusal,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { answerAsTheHub } from '../support/hub-site-context';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

interface SystemPageState {
  folder: string;
  buildStatus: (now: Date) => SystemStatus;
  isThroughHub: boolean;
  shows: string;
}

// SCREENSHOTS_STATE picks one state, so each lands in the folder of its own plan item.
const STATES: Readonly<Record<string, SystemPageState>> = {
  'system-page-through-hub': {
    folder: 'dist/showcase/system-page-through-hub',
    buildStatus: buildSystemStatus,
    isThroughHub: true,
    shows: 'Through the hub this page is read-only.',
  },
  'system-page-failed-upgrade': {
    folder: 'dist/showcase/system-page-failed-upgrade',
    buildStatus: buildSystemStatusAfterFailedUpgrade,
    isThroughHub: false,
    shows: FAILED_UPGRADE_REASON,
  },
  'system-page-old-unit-refused': {
    folder: 'dist/showcase/system-page-old-unit-refused',
    buildStatus: buildSystemStatusAfterOldUnitRefusal,
    isThroughHub: false,
    shows: 'Upgrade the upgrade unit, then 0.5.0',
  },
};

const CHOSEN_STATE = process.env['SCREENSHOTS_STATE'];

async function openSystemPage(
  page: Page,
  state: SystemPageState,
): Promise<void> {
  await stubApi(page);
  if (state.isThroughHub) {
    await answerAsTheHub(page, HUB_SITE_CONTEXT);
  }
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: state.buildStatus(new Date()),
    },
  ]);
  await page.goto('/system');
  await expect(page.locator('temp-system-page')).toContainText(state.shows);
}

for (const [stateName, state] of Object.entries(STATES)) {
  if (CHOSEN_STATE && CHOSEN_STATE !== stateName) continue;
  for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
    test.describe(`${stateName}, ${formFactorName}`, () => {
      test.use(formFactor);

      test('system', async ({ page }) => {
        await openSystemPage(page, state);
        await shootFullPage(
          page,
          readScreenshotsFolder(state.folder),
          `system-${formFactorName}`,
        );
      });
    });
  }
}
