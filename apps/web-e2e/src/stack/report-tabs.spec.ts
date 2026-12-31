import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/stack';

// Runs against tools/e2e-stack.sh, whose simulated nodes give each report something to show.
const PHONE_VIEWPORT = { width: 390, height: 844 };
const CLICK_GIVES_UP_AFTER_MILLISECONDS = 1_000;
const TAB_BAR_REACHES_ITS_END_WITHIN_MILLISECONDS = 10_000;
const PAGE_RIGHT_BUTTON = '.mat-mdc-tab-header-pagination-after';
const DISABLED_PAGE_BUTTON = 'mat-mdc-tab-header-pagination-disabled';

interface ReportTab {
  path: string;
  tabLabel: string;
  heading: string;
}

const RUNTIME: ReportTab = {
  path: 'runtime',
  tabLabel: 'Runtime',
  heading: 'Equipment runtime',
};
const FREEZE_MARGIN: ReportTab = {
  path: 'freeze-margin',
  tabLabel: 'Freeze margin',
  heading: 'Freeze margin',
};
const TIME_IN_RANGE: ReportTab = {
  path: 'time-in-range',
  tabLabel: 'Time in range',
  heading: 'Time in range',
};
const NODE_HEALTH: ReportTab = {
  path: 'node-health',
  tabLabel: 'Agent health',
  heading: 'Agent health',
};
const CO2_ENRICHMENT: ReportTab = {
  path: 'co2-enrichment',
  tabLabel: 'CO₂ enrichment',
  heading: 'CO₂ enrichment',
};

function findTab(page: Page, report: ReportTab): Locator {
  return page.locator('[mat-tab-link]').filter({ hasText: report.tabLabel });
}

async function isAtTheEnd(scrollRightButton: Locator): Promise<boolean> {
  const classes = (await scrollRightButton.getAttribute('class')) ?? '';
  return classes.split(' ').includes(DISABLED_PAGE_BUTTON);
}

// Reads the end before every press, as the bar pages with an animation and disables its button late.
async function pageTabBarToTheEnd(page: Page): Promise<void> {
  const scrollRightButton = page.locator(PAGE_RIGHT_BUTTON);
  await expect(async () => {
    if (!(await isAtTheEnd(scrollRightButton))) {
      await scrollRightButton.click({
        timeout: CLICK_GIVES_UP_AFTER_MILLISECONDS,
      });
    }
    expect(await isAtTheEnd(scrollRightButton)).toBe(true);
  }).toPass({ timeout: TAB_BAR_REACHES_ITS_END_WITHIN_MILLISECONDS });
}

async function shouldShowReport(page: Page, report: ReportTab): Promise<void> {
  await expect(page).toHaveURL(
    (url) => url.pathname === `/reports/${report.path}`,
  );
  await expect(findTab(page, report)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('temp-report-section h2')).toHaveText(
    report.heading,
  );
  await expect(page).toHaveTitle(`${report.tabLabel} - Reports - tempestas`);
}

// Each test opens a fresh browser context, so no report is remembered from an earlier test.
test.describe('Moving between the reports', () => {
  test('opens runtime first, switches tabs, and goes back with the browser', async ({
    page,
  }) => {
    await page.goto('/reports');
    await shouldShowReport(page, RUNTIME);

    await findTab(page, FREEZE_MARGIN).click();
    await shouldShowReport(page, FREEZE_MARGIN);

    await findTab(page, NODE_HEALTH).click();
    await shouldShowReport(page, NODE_HEALTH);

    await page.goBack();
    await shouldShowReport(page, FREEZE_MARGIN);
  });

  test('opens the report viewed last when /reports is opened again', async ({
    page,
  }) => {
    await page.goto(`/reports/${TIME_IN_RANGE.path}`);
    await shouldShowReport(page, TIME_IN_RANGE);

    await page.goto('/reports');
    await shouldShowReport(page, TIME_IN_RANGE);
  });

  test('pages the tab bar sideways on a phone', async ({ page }) => {
    await page.setViewportSize(PHONE_VIEWPORT);
    await page.goto(`/reports/${RUNTIME.path}`);

    await expect(page.locator(PAGE_RIGHT_BUTTON)).toBeVisible();
    await pageTabBarToTheEnd(page);
    await findTab(page, CO2_ENRICHMENT).click();
    await shouldShowReport(page, CO2_ENRICHMENT);
  });
});
