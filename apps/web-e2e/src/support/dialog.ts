import type { Locator, Page } from '@playwright/test';

// Case-sensitive, unlike a plain hasText string, so 'Node' does not find a hint about the node.
function matchContaining(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

function matchStartingWith(text: string): RegExp {
  return new RegExp(`^${matchContaining(text).source}`);
}

export function findDialog(page: Page): Locator {
  return page.locator('mat-dialog-container');
}

// A closing dialog can still be in the page while the next one opens, so the newest is taken.
export function findOpenDialog(page: Page): Locator {
  return findDialog(page).last();
}

// Several labels start alike, such as Sensor and Sensor id, so the first in the form is taken.
export function findField(page: Page, label: string): Locator {
  const fieldLabel = page.locator('mat-label', {
    hasText: matchStartingWith(label),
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
  await findOption(page, option).click();
}

export function findOption(page: Page, option: string): Locator {
  return page
    .locator('mat-option')
    .filter({ hasText: matchContaining(option) })
    .first();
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
