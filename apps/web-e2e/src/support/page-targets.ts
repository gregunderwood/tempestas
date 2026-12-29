import type { Locator, Page } from '@playwright/test';
import { findDialog, findField } from './dialog';
import { findConfigurationCard } from './simulated-pi';

export function pageButton(label: string): (page: Page) => Locator {
  return (page) => page.locator('button').filter({ hasText: label }).first();
}

export function dialogInput(label: string): (page: Page) => Locator {
  return (page) => findField(page, label).locator('input');
}

export function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

export function deviceCards(page: Page): Locator {
  return page.locator('.temp-cards');
}

export function deviceCard(name: string): (page: Page) => Locator {
  return (page) => page.locator('mat-card').filter({ hasText: name });
}

export function deviceState(name: string): (page: Page) => Locator {
  return (page) => deviceCard(name)(page).locator('mat-card-content strong');
}

export function deviceCardButton(
  name: string,
  label: string,
): (page: Page) => Locator {
  return (page) =>
    deviceCard(name)(page).locator('button').filter({ hasText: label });
}

export function automationToggle(name: string): (page: Page) => Locator {
  return (page) => deviceCard(name)(page).locator('mat-slide-toggle button');
}

export function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}

export function configurationButton(label: string): (page: Page) => Locator {
  return (page) =>
    findConfigurationCard(page)
      .locator('button')
      .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
}

export function confirmation(page: Page): Locator {
  return findConfigurationCard(page).locator('.confirm');
}

export function configurationStatus(page: Page): Locator {
  return findConfigurationCard(page).locator('mat-card-subtitle');
}
