import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import {
  ZONE_DISPLAY_NAME,
  buildFollowerSystemStatus,
  buildNode,
  buildProbeReading,
  buildReading,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/follower-hides-template',
);
const LEADER_ONLY_LINE =
  'Rules are changed on the leader, by applying a reviewed template.';

async function openZonesOnAFollower(page: Page): Promise<void> {
  await stubApi(page, [buildNode()], { isFollower: true });
  const now = new Date();
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: buildFollowerSystemStatus(now),
    },
    { event: REALTIME_EVENTS.readingLatest, payload: buildProbeReading(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto('/zones');
  await expect(
    page.locator('.zone').filter({ hasText: ZONE_DISPLAY_NAME }),
  ).toContainText(LEADER_ONLY_LINE);
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`the zones page on a follower, ${formFactorName}`, () => {
    test.use(formFactor);

    test('zones', async ({ page }) => {
      await openZonesOnAFollower(page);
      await shootFullPage(page, SCREENSHOTS_FOLDER, `zones-${formFactorName}`);
    });
  });
}
