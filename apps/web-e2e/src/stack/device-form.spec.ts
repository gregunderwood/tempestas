import type { Locator, Page } from '@playwright/test';
import {
  chooseOption,
  findDialog,
  findField,
  pressInDialog,
  typeInto,
} from '../support/dialog';
import { expect, test, type StackApi } from '../support/stack';
import { removeDevicesNamedFrom } from './test-devices';

// Runs against tools/e2e-stack.sh, which admits the simulated nodes but creates no devices.
const SIMULATED_PI_SLUG = 'sim-pi';
const DEVICE_NAME_PREFIX = 'E2E';
const ADDED_DEVICE = `${DEVICE_NAME_PREFIX} heater`;
const DEVICE_FROM_ANOTHER_PAGE = `${DEVICE_NAME_PREFIX} fan`;
const FIRST_PIN = 4;
const MOVED_TO_PIN = 6;
const PIN_FROM_ANOTHER_PAGE = 5;
const FIRST_RATING = '40000';
const CHANGED_RATING = '60000';

function removeTestDevices(stackApi: StackApi): Promise<void> {
  return removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX);
}

function findDeviceCard(page: Page, name: string): Locator {
  return page.locator('mat-card').filter({ hasText: name });
}

function findDeviceState(page: Page, name: string): Locator {
  return findDeviceCard(page, name).locator('mat-card-content strong');
}

async function pressInDeviceCard(
  page: Page,
  name: string,
  label: string,
): Promise<void> {
  await findDeviceCard(page, name)
    .locator('button')
    .filter({ hasText: label })
    .click();
}

test.describe('Adding and editing a device from the Devices page', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(({ stackApi }) => removeTestDevices(stackApi));

  test.afterAll(({ stackApi }) => removeTestDevices(stackApi));

  test('asks for a name, then adds the device', async ({ page }) => {
    await page.goto('/devices');
    await page.locator('button').filter({ hasText: 'Add device' }).click();

    await chooseOption(page, 'Agent', SIMULATED_PI_SLUG);
    await chooseOption(page, 'GPIO pin', String(FIRST_PIN));
    await chooseOption(page, 'On level', 'High (1)');
    await typeInto(page, 'On delay', '0');
    await typeInto(page, 'Input rating', FIRST_RATING);
    await expect(findDialog(page)).toContainText(
      'Check them against the wiring',
    );
    await pressInDialog(page, 'Add device');
    await expect(findField(page, 'Name')).toContainText(
      'A device needs a name.',
    );

    await typeInto(page, 'Name', ADDED_DEVICE);
    await pressInDialog(page, 'Add device');

    await expect(findDialog(page)).toHaveCount(0);
    await expect(findDeviceCard(page, ADDED_DEVICE)).toContainText(
      `${SIMULATED_PI_SLUG} · pin ${FIRST_PIN}`,
    );
  });

  test('marks a pin another device already uses', async ({ page }) => {
    await page.goto('/devices');
    await page.locator('button').filter({ hasText: 'Add device' }).click();

    await chooseOption(page, 'Agent', SIMULATED_PI_SLUG);
    await findField(page, 'GPIO pin').locator('mat-select').click();
    await expect(
      page.locator('mat-option').filter({ hasText: `used by ${ADDED_DEVICE}` }),
    ).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await pressInDialog(page, 'Cancel');
  });

  test('warns before moving a device to another pin, then saves the move and the rating', async ({
    page,
  }) => {
    await page.goto('/devices');
    await pressInDeviceCard(page, ADDED_DEVICE, 'Edit');
    await expect(findField(page, 'Input rating').locator('input')).toHaveValue(
      FIRST_RATING,
    );

    await chooseOption(page, 'GPIO pin', String(MOVED_TO_PIN));
    await expect(findDialog(page).locator('[role="alert"]')).toContainText(
      `Moving to pin ${MOVED_TO_PIN}`,
    );
    await typeInto(page, 'Input rating', CHANGED_RATING);
    await pressInDialog(page, 'Save');

    await expect(findDialog(page)).toHaveCount(0);
    await expect(findDeviceCard(page, ADDED_DEVICE)).toContainText(
      `pin ${MOVED_TO_PIN}`,
    );
    await pressInDeviceCard(page, ADDED_DEVICE, 'Edit');
    await expect(findField(page, 'Input rating').locator('input')).toHaveValue(
      CHANGED_RATING,
    );
    await pressInDialog(page, 'Cancel');
  });

  test('locks the pin and on level while the device is on', async ({
    page,
  }) => {
    await page.goto('/devices');
    await pressInDeviceCard(page, ADDED_DEVICE, 'Turn on');
    await expect(findDeviceState(page, ADDED_DEVICE)).toHaveText('ON');

    await pressInDeviceCard(page, ADDED_DEVICE, 'Edit');
    await expect(findDialog(page)).toContainText(
      `${ADDED_DEVICE} is on. Turn it off before changing its pin`,
    );
    await expect(
      findField(page, 'GPIO pin').locator('mat-select'),
    ).toHaveAttribute('aria-disabled', 'true');
    await expect(
      findField(page, 'On level').locator('mat-select'),
    ).toHaveAttribute('aria-disabled', 'true');
    await pressInDialog(page, 'Cancel');

    await pressInDeviceCard(page, ADDED_DEVICE, 'Turn off');
    await expect(findDeviceState(page, ADDED_DEVICE)).toHaveText('off');
  });

  test('shows a device added on another page without a reload', async ({
    page,
    stackApi,
  }) => {
    await page.goto('/devices');
    await expect(findDeviceCard(page, ADDED_DEVICE)).toBeVisible();

    await stackApi.post('/api/devices', {
      nodeId: SIMULATED_PI_SLUG,
      name: DEVICE_FROM_ANOTHER_PAGE,
      gpio: PIN_FROM_ANOTHER_PAGE,
      onLevel: 1,
      onDelayDuration: 0,
    });

    await expect(findDeviceCard(page, DEVICE_FROM_ANOTHER_PAGE)).toContainText(
      `pin ${PIN_FROM_ANOTHER_PAGE}`,
    );
  });
});
