import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import {
  LONG_OUT_PROBE_SENSOR_ID,
  PROBE_SENSOR_ID,
  buildProbeReading,
  buildReading,
  buildSystemStatus,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/dashboard-quiet-probes',
);
const QUIET_PROBE_SENSOR_IDS = [PROBE_SENSOR_ID, LONG_OUT_PROBE_SENSOR_ID];

async function openDashboardWithQuietProbes(page: Page): Promise<void> {
  await stubApi(page);
  const now = new Date();
  await installFakeRealtimeServer(page, [
    { event: REALTIME_EVENTS.systemStatus, payload: buildSystemStatus(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildProbeReading(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto('/');
}

async function shouldListEveryQuietProbe(page: Page): Promise<void> {
  for (const sensorId of QUIET_PROBE_SENSOR_IDS) {
    await expect(
      page.locator('.banner__sensors li').filter({ hasText: sensorId }),
    ).toBeVisible();
  }
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`the dashboard with quiet probes, ${formFactorName}`, () => {
    test.use(formFactor);

    test('dashboard', async ({ page }) => {
      await openDashboardWithQuietProbes(page);
      await shouldListEveryQuietProbe(page);
      await shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `dashboard-${formFactorName}`,
      );
    });
  });
}
