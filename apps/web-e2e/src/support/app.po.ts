import type { Locator, Page } from '@playwright/test';

export const findPageHeading = (page: Page): Locator => page.locator('h1');

export const findNavLink = (page: Page, label: string): Locator =>
  page.locator('nav[aria-label="Main"] a').filter({ hasText: label });

export const findMenuButton = (page: Page): Locator =>
  page.locator('button[aria-controls="temp-nav"]');

// The shell renders the indicator twice, in the rail foot and the top bar, and shows one per width.
export const findLiveIndicator = (page: Page): Locator =>
  page
    .locator('.temp-link-label')
    .filter({ visible: true, hasText: /^(live|offline)$/ });
