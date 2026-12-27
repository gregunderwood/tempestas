import { expect, test } from '@playwright/test';
import { DEVICE_CARDS_NOW, stubDeviceCards } from '../fixtures/device-cards';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const ITEMS: Readonly<Record<string, boolean>> = {
  'cooldown-card': true,
  'cards-without-cooldown': false,
};

const SCREENSHOTS_FOLDER = readScreenshotsFolder('dist/showcase');

for (const [itemName, isHeaterCoolingDown] of Object.entries(ITEMS)) {
  for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
    test.describe(`${itemName}, ${formFactorName}`, () => {
      test.use(formFactor);

      test('devices', async ({ page }) => {
        await stubApi(page);
        await stubDeviceCards(page, isHeaterCoolingDown);
        await installFakeRealtimeServer(page, []);
        await page.clock.setFixedTime(DEVICE_CARDS_NOW);
        await page.goto('/devices');
        await expect(page.locator('temp-devices-page mat-card')).toHaveCount(4);
        await shootFullPage(
          page,
          `${SCREENSHOTS_FOLDER}/${itemName}`,
          `devices-${formFactorName}`,
        );
      });
    });
  }
}
