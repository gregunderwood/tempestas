import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { buildSystemStatus } from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { holdReportRequests } from '../support/held-report-requests';
import {
  findLoadingAnnouncement,
  REPORT_TAB_PAGES,
} from '../support/report-tabs';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/held-report-loading',
);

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

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`a report held in its first load, ${formFactorName}`, () => {
    test.use(formFactor);

    for (const report of REPORT_TAB_PAGES) {
      test(report.path, async ({ page }) => {
        await openHeldReport(page, report.path);
        await expect(findLoadingAnnouncement(page, report)).toBeAttached();
        await shootFullPage(
          page,
          SCREENSHOTS_FOLDER,
          `reports-${report.path}-${formFactorName}`,
        );
      });
    }
  });
}
