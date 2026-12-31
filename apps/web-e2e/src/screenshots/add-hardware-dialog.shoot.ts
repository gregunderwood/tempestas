import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { buildAddedMachine, buildSystemStatus } from '../fixtures/greenhouse';
import {
  findDialog,
  findHardwareChoice,
  pressInDialog,
  typeInto,
} from '../support/dialog';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/add-hardware-dialog',
);
const CREATED_STATUS_CODE = 201;

async function openAddHardware(page: Page): Promise<void> {
  await stubApi(page);
  await answerAddedAgent(page);
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: buildSystemStatus(new Date()),
    },
  ]);
  await page.goto('/nodes');
  await page.locator('button').filter({ hasText: 'Add hardware' }).click();
  await expect(findDialog(page)).toContainText('What are you adding?');
}

async function answerAddedAgent(page: Page): Promise<void> {
  await page.route('**/api/machines', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      status: CREATED_STATUS_CODE,
      json: buildAddedMachine(new Date()),
    });
  });
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`add hardware on ${formFactorName}`, () => {
    test.use(formFactor);

    const shootStep = (page: Page, step: string) =>
      shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `add-hardware-${step}-${formFactorName}`,
      );

    test('choice', async ({ page }) => {
      await openAddHardware(page);
      await shootStep(page, 'choice');
    });

    test('controller-kinds', async ({ page }) => {
      await openAddHardware(page);
      await findHardwareChoice(page, 'Controller').click();
      await expect(findDialog(page)).toContainText('Agent and web app');
      await expect(findDialog(page)).not.toContainText('Pico');
      await shootStep(page, 'controller-kinds');
    });

    test('agent-kinds', async ({ page }) => {
      await openAddHardware(page);
      await findHardwareChoice(page, 'Agent').click();
      await expect(findDialog(page)).toContainText('Linux agent');
      await expect(findDialog(page)).toContainText('Pico');
      await shootStep(page, 'agent-kinds');
    });

    test('command', async ({ page }) => {
      await openAddHardware(page);
      await findHardwareChoice(page, 'Agent').click();
      await typeInto(page, 'Name', 'bench-pi');
      await pressInDialog(page, 'Make its command');
      await expect(findDialog(page).locator('.temp-command')).toContainText(
        '/join',
      );
      await shootStep(page, 'command');
    });
  });
}
