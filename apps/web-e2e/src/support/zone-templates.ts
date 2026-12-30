import type { Locator, Page } from '@playwright/test';
import { findDialog } from './dialog';

export type Target = (page: Page) => Locator;

const PAGE_WITH_NO_DIALOG_OPEN = 'body:not(:has(mat-dialog-container))';

export function findZoneCard(zoneName: string): Target {
  return (page) => findZoneCardWithin(page, page.locator('body'), zoneName);
}

// Matches only once every dialog has closed, which the apply dialog does after the server saves.
export function findZoneCardOnceDialogCloses(zoneName: string): Target {
  return (page) =>
    findZoneCardWithin(page, page.locator(PAGE_WITH_NO_DIALOG_OPEN), zoneName);
}

function findZoneCardWithin(
  page: Page,
  root: Locator,
  zoneName: string,
): Locator {
  return root
    .locator('mat-card')
    .filter({ has: page.locator('.zone__name', { hasText: zoneName }) });
}

export function findApplyTemplateButton(zoneName: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).getByRole('button', {
      name: 'Apply a template',
    });
}

export function findTemplateChoice(templateName: string): Target {
  return (page) =>
    findDialog(page).locator('mat-radio-button').filter({
      hasText: templateName,
    });
}

export function findTemplatePreview(page: Page): Locator {
  return findDialog(page).locator('[aria-label="What it sets"]');
}

export function findDroppedDevicesPreview(page: Page): Locator {
  return findTemplatePreview(page).locator('[role="alert"]');
}

export function findDroppedDevicesOutcome(page: Page): Locator {
  return findDialog(page).locator(
    '[aria-label="What happened to each device"]',
  );
}

export function findHeatNotConfirmed(page: Page): Locator {
  return findDialog(page).locator('[aria-label="Why it was not applied"]');
}

export function findDialogButton(label: string): Target {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

export function findZoneRule(zoneName: string, roleLabel: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).locator(`[aria-label="${roleLabel} rule"]`);
}

export function findDevicesWithNoRule(zoneName: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).locator('[aria-label="Devices with no rule"]');
}

export function findRuleChanges(zoneName: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).locator('[aria-label="Rule changes"]');
}
