import type { Locator, Page } from '@playwright/test';

// Case-sensitive, unlike a plain hasText string, so 'Node' does not find a hint about the node.
function containing(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

function startingWith(text: string): RegExp {
  return new RegExp(`^${containing(text).source}`);
}

export function findDialog(page: Page): Locator {
  return page.locator('mat-dialog-container');
}

// Several labels start alike, such as Sensor and Sensor id, so the first in the form is taken.
export function findField(page: Page, label: string): Locator {
  const fieldLabel = page.locator('mat-label', {
    hasText: startingWith(label),
  });
  return findDialog(page)
    .locator('mat-form-field')
    .filter({ has: fieldLabel })
    .first();
}

export async function chooseOption(
  page: Page,
  label: string,
  option: string,
): Promise<void> {
  await findField(page, label).locator('mat-select').click();
  await page
    .locator('mat-option')
    .filter({ hasText: containing(option) })
    .first()
    .click();
}

export async function typeInto(
  page: Page,
  label: string,
  text: string,
): Promise<void> {
  await findField(page, label).locator('input').fill(text);
}

export async function pressInDialog(page: Page, label: string): Promise<void> {
  await findDialog(page).locator('button').filter({ hasText: label }).click();
}
