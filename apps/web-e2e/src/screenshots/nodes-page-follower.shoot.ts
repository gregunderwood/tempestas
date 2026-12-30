import { expect, test } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { buildSystemStatus } from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const DEFAULT_FOLDER = 'dist/showcase/nodes-page-follower';

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`nodes-page-follower, ${formFactorName}`, () => {
    test.use(formFactor);

    test('nodes', async ({ page }) => {
      await stubApi(page);
      await installFakeRealtimeServer(page, [
        {
          event: REALTIME_EVENTS.systemStatus,
          payload: { ...buildSystemStatus(new Date()), isLeading: false },
        },
      ]);
      await page.goto('/nodes');
      await expect(page.locator('temp-add-box-panel')).toContainText(
        'Boxes are added on the leader’s dashboard',
      );
      await shootFullPage(
        page,
        readScreenshotsFolder(DEFAULT_FOLDER),
        `nodes-${formFactorName}`,
      );
    });
  });
}
