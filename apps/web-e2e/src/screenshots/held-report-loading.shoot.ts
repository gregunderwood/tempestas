import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { buildSystemStatus } from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { holdReportRequests } from '../support/held-report-requests';
import {
  findLoadingAnnouncement,
  REPORT_TAB_PAGES,
} from '../support/report-tabs';
import { stubApi } from '../support/stub-api';

// The same widths and scales as tools/lib/full-page-screenshot.mjs, so these sit beside its shots.
const FORM_FACTORS = {
  desktop: { viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
} as const;

const SCREENSHOTS_FOLDER =
  process.env['HELD_SCREENSHOTS_FOLDER'] ?? 'dist/showcase/held-report-loading';
const SIDE_LABEL = process.env['HELD_SCREENSHOTS_LABEL'] ?? 'after';

async function openHeldReport(page: Page, path: string): Promise<void> {
  await stubApi(page);
  await holdReportRequests(page);
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: buildSystemStatus(new Date()),
    },
  ]);
  await page.goto(`/reports/${path}`);
}

// Two frames let the pinboard measure its cards and pack them before the shot.
async function waitForLayoutToSettle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`a report held in its first load, ${formFactorName}`, () => {
    test.use(formFactor);

    for (const report of REPORT_TAB_PAGES) {
      test(report.path, async ({ page }) => {
        await openHeldReport(page, report.path);
        await expect(findLoadingAnnouncement(page, report)).toBeAttached();
        await waitForLayoutToSettle(page);
        await page.screenshot({
          path: join(
            SCREENSHOTS_FOLDER,
            `reports-${report.path}-${formFactorName}-${SIDE_LABEL}.png`,
          ),
          fullPage: true,
          animations: 'disabled',
        });
      });
    }
  });
}
