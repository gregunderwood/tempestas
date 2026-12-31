import type { Locator, Page } from '@playwright/test';

export interface ReportTabPage {
  path: string;
  tabLabel: string;
  subject: string;
}

export const REPORT_TAB_PAGES: readonly ReportTabPage[] = [
  { path: 'runtime', tabLabel: 'Runtime', subject: 'equipment runtime' },
  {
    path: 'freeze-margin',
    tabLabel: 'Freeze margin',
    subject: 'freeze margin',
  },
  {
    path: 'time-in-range',
    tabLabel: 'Time in range',
    subject: 'time in range',
  },
  { path: 'node-health', tabLabel: 'Agent health', subject: 'agent health' },
  {
    path: 'co2-enrichment',
    tabLabel: 'CO₂ enrichment',
    subject: 'CO₂ enrichment',
  },
];

export function findReportTab(page: Page, report: ReportTabPage): Locator {
  return page.locator('[mat-tab-link]').filter({ hasText: report.tabLabel });
}

export function findLoadingAnnouncement(
  page: Page,
  report: ReportTabPage,
): Locator {
  return page.getByText(`Loading ${report.subject}…`);
}

export function findReportSpinner(page: Page): Locator {
  return page.getByTestId('report-spinner');
}

export function findPlaceholderCards(page: Page): Locator {
  return page.getByTestId('report-placeholder');
}

export function findReportCards(page: Page): Locator {
  return page.getByTestId('report-card');
}
