import type { Page } from '@playwright/test';
import {
  chooseOption,
  findDialog,
  pressInDialog,
  typeInto,
} from '../support/dialog';
import {
  EMPTY_STARTING_STATE,
  ANSWERED_WITHIN_MILLISECONDS,
  SIMULATED_PI,
  addLoadWithoutCutOffChoice,
  findConfigurationCard,
  readStartingState,
  sendStartingStateBack,
  type StartingState,
} from '../support/simulated-pi';
import { expect, test } from '../support/stack';
import { removeDevicesNamedFrom } from './test-devices';

const DEVICE_NAME_PREFIX = 'E2E configured';
const FAN = `${DEVICE_NAME_PREFIX} fan`;
const FAN_PIN = 17;

let startingState: StartingState = EMPTY_STARTING_STATE;

async function pressInConfigurationCard(
  page: Page,
  label: string,
): Promise<void> {
  await findConfigurationCard(page)
    .locator('button')
    .filter({ hasText: label })
    .click();
}

test.describe('Configuring a node from its page', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ stackApi }) => {
    await removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX);
    startingState = await readStartingState(stackApi);
    await addLoadWithoutCutOffChoice(stackApi, { name: FAN, pin: FAN_PIN });
  });

  test.afterAll(({ stackApi, browser }, { project }) =>
    sendStartingStateBack(
      stackApi,
      browser,
      project.use.baseURL,
      startingState,
      DEVICE_NAME_PREFIX,
    ),
  );

  test('will not send until each load has a cut-off choice', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);

    await expect(findConfigurationCard(page)).toContainText(FAN);
    await expect(findConfigurationCard(page)).toContainText(
      'cut-off choice not made',
    );
    await expect(
      findConfigurationCard(page)
        .locator('button')
        .filter({ hasText: 'Send to agent' }),
    ).toBeDisabled();
    await expect(findConfigurationCard(page)).toContainText(`${FAN}.`);
  });

  test('takes the cut-off choice from the device form', async ({ page }) => {
    await page.goto('/devices');
    await page
      .locator('mat-card')
      .filter({ hasText: FAN })
      .locator('button')
      .filter({ hasText: 'Edit' })
      .click();

    await chooseOption(page, 'While the agent is cut off', 'Off');
    await pressInDialog(page, 'Save');
    await expect(findDialog(page)).toHaveCount(0);

    await page.goto(`/nodes/${SIMULATED_PI}`);
    await expect(findConfigurationCard(page)).toContainText(
      'off while cut off, held high',
    );
  });

  test('sets the sensor, which sends nothing yet', async ({ page }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await pressInConfigurationCard(page, 'Edit sensor');

    await chooseOption(page, 'Sensor', 'Simulated');
    await typeInto(page, 'Sample every', '10');
    await pressInDialog(page, 'Save');

    await expect(findDialog(page)).toHaveCount(0);
    await expect(findConfigurationCard(page)).toContainText(
      'Simulated sensor: every 10 s',
    );
  });

  test('asks first, sends what it showed, and follows the node to up to date', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await pressInConfigurationCard(page, 'Send to agent');

    await expect(findConfigurationCard(page)).toContainText(
      `Claims BCM ${FAN_PIN} (${FAN}): off while cut off, held high.`,
    );
    await expect(findConfigurationCard(page)).toContainText(
      `${FAN} runs from power-on until the agent claims its pin`,
    );
    await expect(findConfigurationCard(page)).toContainText(
      'restarts the agent',
    );
    await pressInConfigurationCard(page, 'Send');

    await expect(findConfigurationCard(page)).toContainText('up to date', {
      timeout: ANSWERED_WITHIN_MILLISECONDS,
    });
    await expect(findConfigurationCard(page)).toContainText(': accepted');
  });
});
