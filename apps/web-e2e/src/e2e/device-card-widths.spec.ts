import { expect, test, type Page } from '@playwright/test';
import {
  COOLDOWN_LEFT_MILLISECONDS,
  DEVICE_CARDS_NOW,
  stubDeviceCards,
} from '../fixtures/device-cards';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { FORM_FACTORS } from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const DEVICE_COUNT = 4;

async function openDevicesPage(
  page: Page,
  isHeaterCoolingDown: boolean,
): Promise<void> {
  await stubApi(page);
  await stubDeviceCards(page, isHeaterCoolingDown);
  await installFakeRealtimeServer(page, []);
  await page.clock.install({ time: DEVICE_CARDS_NOW });
  await page.goto('/devices');
  await expect(findCards(page)).toHaveCount(DEVICE_COUNT);
}

function findCards(page: Page) {
  return page.locator('temp-devices-page mat-card');
}

async function measureCards(
  page: Page,
): Promise<{ widths: number[]; rows: number; overflow: number }> {
  const boxes = await findCards(page).evaluateAll((cards) =>
    cards.map((card) => card.getBoundingClientRect().toJSON() as DOMRect),
  );
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  return {
    widths: boxes.map((box) => box.width),
    rows: new Set(boxes.map((box) => box.top)).size,
    overflow,
  };
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  const expectedRows = formFactorName === 'desktop' ? 1 : DEVICE_COUNT;

  test.describe(`device cards, ${formFactorName}`, () => {
    test.use(formFactor);

    test('keep their width before, during and after a cooldown', async ({
      page,
    }) => {
      await openDevicesPage(page, false);
      const before = await measureCards(page);

      await openDevicesPage(page, true);
      await expect(findCards(page).first()).toContainText('can restart in 3:1');
      const during = await measureCards(page);

      await page.clock.fastForward(COOLDOWN_LEFT_MILLISECONDS);
      await expect(page.getByText('can restart')).toHaveCount(0);
      const after = await measureCards(page);

      expect(before).toMatchObject({ rows: expectedRows, overflow: 0 });
      expect(during).toEqual(before);
      expect(after).toEqual(before);
    });
  });
}
