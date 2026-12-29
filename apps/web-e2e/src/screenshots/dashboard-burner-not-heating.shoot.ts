import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import {
  NO_PROGRESS_HEADLINE,
  buildProbeReading,
  buildReading,
  buildSystemStatusWithBurnerNotHeating,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/no-progress-banner',
);
// A base from before the banner is sent the same status and shows nothing of it.
const IS_BASE_WITHOUT_BANNER = process.env['SCREENSHOTS_LABEL'] === 'before';

async function openDashboardWithBurnerNotHeating(page: Page): Promise<void> {
  await stubApi(page);
  const now = new Date();
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: buildSystemStatusWithBurnerNotHeating(now),
    },
    { event: REALTIME_EVENTS.readingLatest, payload: buildProbeReading(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto('/');
  await expect(page.locator('temp-node-stat-card').first()).toBeVisible();
}

async function shouldShowWhetherBurnerHeats(page: Page): Promise<void> {
  await expect(page.getByText(NO_PROGRESS_HEADLINE)).toHaveCount(
    IS_BASE_WITHOUT_BANNER ? 0 : 1,
  );
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`the dashboard with a burner not heating, ${formFactorName}`, () => {
    test.use(formFactor);

    test('dashboard', async ({ page }) => {
      await openDashboardWithBurnerNotHeating(page);
      await shouldShowWhetherBurnerHeats(page);
      await shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `dashboard-${formFactorName}`,
      );
    });
  });
}
