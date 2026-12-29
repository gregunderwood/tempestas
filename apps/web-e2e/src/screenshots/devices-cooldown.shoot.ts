import { expect, test } from '@playwright/test';
import {
  DEVICE_CARDS_NOW,
  DEVICE_COUNT,
  findDeviceCards,
  openDevicesPage,
} from '../fixtures/device-cards';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';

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
        await page.clock.setFixedTime(DEVICE_CARDS_NOW);
        await openDevicesPage(page, { isHeaterCoolingDown });
        await expect(findDeviceCards(page)).toHaveCount(DEVICE_COUNT);
        await shootFullPage(
          page,
          `${SCREENSHOTS_FOLDER}/${itemName}`,
          `devices-${formFactorName}`,
        );
      });
    });
  }
}
