import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/stack';

// Runs against tools/e2e-stack.sh: the fake driver plays each update through, a step every 1.5 s.
const SIMULATED_PI = 'sim-pi';
const SIMULATED_ESP32 = 'sim-esp32';
const RUNNING_VERSION = '1.2.0';
const OFFERED_VERSION = '1.2.1';
const UPDATE_FINISHED_WITHIN_MILLISECONDS = 20_000;

function findSoftwareCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: 'Software' });
}

function findSoftwareButton(page: Page, label: string): Locator {
  return findSoftwareCard(page).locator('button').filter({ hasText: label });
}

async function pressInSoftwareCard(page: Page, label: string): Promise<void> {
  await findSoftwareButton(page, label).click();
}

async function confirmFromSoftwareCard(
  page: Page,
  label: string,
): Promise<void> {
  await pressInSoftwareCard(page, label);
  await expect(findSoftwareCard(page)).toContainText('fail-safe levels');
  await pressInSoftwareCard(page, label);
}

async function shouldFinishHealthy(page: Page, attempt: string): Promise<void> {
  await expect(
    findSoftwareCard(page).locator('.progress').filter({ hasText: attempt }),
  ).toBeVisible();
  await expect(findSoftwareCard(page)).toContainText(`${attempt}: healthy`, {
    timeout: UPDATE_FINISHED_WITHIN_MILLISECONDS,
  });
}

test.describe('Updating a node from its page', () => {
  test.describe.configure({ mode: 'serial' });

  test('asks first, and backs out on Cancel', async ({ page }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);

    await pressInSoftwareCard(page, `Update to ${OFFERED_VERSION}`);
    await expect(findSoftwareCard(page)).toContainText('fail-safe levels');
    await pressInSoftwareCard(page, 'Cancel');

    await expect(findSoftwareCard(page)).not.toContainText('fail-safe levels');
    await expect(
      findSoftwareButton(page, `Update to ${OFFERED_VERSION}`),
    ).toBeVisible();
  });

  test('updates the node, follows it to healthy, then rolls it back', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await expect(findSoftwareCard(page)).toContainText(
      `agent-linux ${RUNNING_VERSION}`,
    );

    await confirmFromSoftwareCard(page, `Update to ${OFFERED_VERSION}`);
    await shouldFinishHealthy(page, `Update to ${OFFERED_VERSION}`);
    await expect(findSoftwareCard(page)).toContainText(
      `agent-linux ${OFFERED_VERSION}`,
    );

    await confirmFromSoftwareCard(page, `Roll back to ${RUNNING_VERSION}`);
    await shouldFinishHealthy(page, `Roll back to ${RUNNING_VERSION}`);
    await expect(findSoftwareCard(page)).toContainText(
      `agent-linux ${RUNNING_VERSION}`,
    );
    await expect(
      findSoftwareButton(page, `Update to ${OFFERED_VERSION}`),
    ).toBeVisible();
  });

  test('says why a MicroPython node is not offered an update', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_ESP32}`);

    await expect(findSoftwareCard(page)).toContainText('needs contract 1.1');
    await expect(findSoftwareCard(page).locator('button')).toHaveCount(0);
  });
});
