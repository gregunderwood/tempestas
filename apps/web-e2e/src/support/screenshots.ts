import { join } from 'node:path';
import type { Page } from '@playwright/test';

// The same widths and scales as tools/lib/full-page-screenshot.mjs, so these sit beside its shots.
export const FORM_FACTORS = {
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
} as const;

const SIDE_LABEL = process.env['SCREENSHOTS_LABEL'] ?? 'after';

export function readScreenshotsFolder(defaultFolder: string): string {
  return process.env['SCREENSHOTS_FOLDER'] ?? defaultFolder;
}

// Two frames let a pinboard measure its cards and pack them before the shot.
export async function waitForLayoutToSettle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

export async function shootFullPage(
  page: Page,
  folder: string,
  shotName: string,
): Promise<void> {
  await waitForLayoutToSettle(page);
  await page.screenshot({
    path: join(folder, `${shotName}-${SIDE_LABEL}.png`),
    fullPage: true,
    animations: 'disabled',
  });
}
