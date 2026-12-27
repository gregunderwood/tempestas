import type { Locator, Page } from '@playwright/test';
import { findDialog } from './dialog';

export type Target = (page: Page) => Locator;

export function findZoneCard(zoneName: string): Target {
  return (page) =>
    page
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

export function findRolesTurnedOff(page: Page): Locator {
  return findTemplatePreview(page).locator('[role="alert"]');
}

export function findDialogButton(label: string): Target {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

export function findZoneRule(zoneName: string, roleLabel: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).locator(`[aria-label="${roleLabel} rule"]`);
}

export function findRuleChanges(zoneName: string): Target {
  return (page) =>
    findZoneCard(zoneName)(page).locator('[aria-label="Rule changes"]');
}
