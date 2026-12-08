import type { Page, Route } from '@playwright/test';

const REPORT_API_URLS = '/api/reports/**';

// Registered after stubApi, so it answers the report requests first; leaving them unanswered keeps each tab in its first load.
export async function holdReportRequests(page: Page): Promise<void> {
  await page.route(REPORT_API_URLS, () => undefined);
}

// A report answered at once is gone before anyone sees it load, so each report's first answer waits a while.
export async function delayFirstReportAnswers(
  page: Page,
  delayMilliseconds: number,
): Promise<void> {
  const answeredPaths = new Set<string>();
  await page.route(REPORT_API_URLS, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const isFirstAnswer = !answeredPaths.has(path);
    answeredPaths.add(path);
    if (isFirstAnswer) await waitMilliseconds(delayMilliseconds);
    await route.continue();
  });
}

function waitMilliseconds(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
