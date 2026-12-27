import { expect, test, type Page } from '@playwright/test';
import {
  COOLDOWN_LEFT_MILLISECONDS,
  DEVICE_CARDS_NOW,
  DEVICE_COUNT,
  findDeviceCards,
  openDevicesPage,
} from '../fixtures/device-cards';
import { FORM_FACTORS } from '../support/screenshots';

const LONG_DEVICE_NAME =
  'Propane heater by the north wall, behind the seedling benches';

async function measureCards(
  page: Page,
): Promise<{ widths: number[]; rows: number; overflow: number }> {
  await expect(findDeviceCards(page)).toHaveCount(DEVICE_COUNT);
  const boxes = await findDeviceCards(page).evaluateAll((cards) =>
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
      await page.clock.install({ time: DEVICE_CARDS_NOW });
      await openDevicesPage(page, { isHeaterCoolingDown: false });
      const before = await measureCards(page);

      await openDevicesPage(page, { isHeaterCoolingDown: true });
      await expect(findDeviceCards(page).first()).toContainText(
        'can restart in 3:1',
      );
      const during = await measureCards(page);

      await page.clock.fastForward(COOLDOWN_LEFT_MILLISECONDS);
      await expect(page.getByText('can restart')).toHaveCount(0);
      const after = await measureCards(page);

      expect(before).toMatchObject({ rows: expectedRows, overflow: 0 });
      expect(during).toEqual(before);
      expect(after).toEqual(before);
    });

    test('keep their width however long a name is', async ({ page }) => {
      await openDevicesPage(page, { isHeaterCoolingDown: false });
      const shortNamed = await measureCards(page);

      await openDevicesPage(page, {
        isHeaterCoolingDown: false,
        heaterName: LONG_DEVICE_NAME,
      });
      await expect(findDeviceCards(page).first()).toContainText(
        LONG_DEVICE_NAME,
      );
      const longNamed = await measureCards(page);

      expect(longNamed).toEqual(shortNamed);
    });
  });
}
