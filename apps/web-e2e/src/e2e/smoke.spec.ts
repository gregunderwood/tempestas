import { expect, test, type Locator, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import {
  LONG_OUT_PROBE_SENSOR_ID,
  LONG_OUT_REASON_WORDS,
  NODE_DISPLAY_NAME,
  NODE_SLUG,
  PROBE_OUT_REASON_WORDS,
  PROBE_SENSOR_ID,
  FAILED_UPGRADE_REASON,
  HUB_SITE_CONTEXT,
  STUCK_ON_HEADLINE,
  ZONE_DISPLAY_NAME,
  buildNode,
  buildProbeReading,
  buildReading,
  buildSystemStatus,
  buildSystemStatusAfterFailedUpgrade,
  buildSystemStatusAfterOldUnitRefusal,
  OLD_UNIT_REFUSAL_REASON,
  buildSystemStatusWithBurnerStuckOn,
  buildFollowerSystemStatus,
} from '../fixtures/greenhouse';
import {
  findLiveIndicator,
  findMenuButton,
  findNavLink,
  findPageHeading,
} from '../support/app.po';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { holdReportRequests } from '../support/held-report-requests';
import { answerAsTheHub } from '../support/hub-site-context';
import {
  REPORT_TAB_PAGES,
  findLoadingAnnouncement,
  findPlaceholderCards,
  findReportCards,
  findReportSpinner,
} from '../support/report-tabs';
import { stubApi, type StubOptions } from '../support/stub-api';

const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
const PHONE_VIEWPORT = { width: 390, height: 844 };

type SystemStatusBuilder = typeof buildSystemStatus;

// Waits for the first navigation, which closes the menu and would race an early click.
async function openAppWithLiveFeed(
  page: Page,
  buildStatus: SystemStatusBuilder = buildSystemStatus,
  stubOptions: StubOptions = {},
): Promise<void> {
  await stubApi(page, [buildNode()], stubOptions);
  const now = new Date();
  await installFakeRealtimeServer(page, [
    { event: REALTIME_EVENTS.systemStatus, payload: buildStatus(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildProbeReading(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto('/');
  await shouldShowPage(page, 'Dashboard');
}

async function shouldShowPage(page: Page, heading: string): Promise<void> {
  await expect(findPageHeading(page)).toHaveText(heading);
}

function findZoneName(page: Page): Locator {
  return page.locator('.zone__name').filter({ hasText: ZONE_DISPLAY_NAME });
}

function findNodeCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: NODE_DISPLAY_NAME });
}

test.describe('smoke', () => {
  test.describe('on a desktop', () => {
    test.use({ viewport: DESKTOP_VIEWPORT });

    test.beforeEach(({ page }) => openAppWithLiveFeed(page));

    test('opens on the dashboard with the socket live', async ({ page }) => {
      await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
      await expect(findLiveIndicator(page)).toHaveText('live');
      await expect(findMenuButton(page)).toBeHidden();
    });

    test('shows a card for the node the socket reported', async ({ page }) => {
      const nodeStatCard = page
        .locator('temp-node-stat-card')
        .filter({ hasText: NODE_DISPLAY_NAME });
      await expect(nodeStatCard).toContainText('21.4');
      await expect(nodeStatCard).toContainText('812');
    });

    test('says why a quiet probe is out, on the banner and its node page', async ({
      page,
    }) => {
      const bannerLine = page
        .locator('.banner__sensors li')
        .filter({ hasText: PROBE_SENSOR_ID });
      await expect(bannerLine.locator('.banner__reason')).toContainText(
        PROBE_OUT_REASON_WORDS,
      );

      await page.goto(`/nodes/${NODE_SLUG}`);
      const probe = page
        .locator('.sensor')
        .filter({ hasText: PROBE_SENSOR_ID });
      await expect(probe.locator('.sensor__reason')).toContainText(
        PROBE_OUT_REASON_WORDS,
      );
    });

    test('says why a probe with no reading in the last day is out', async ({
      page,
    }) => {
      const bannerLine = page
        .locator('.banner__sensors li')
        .filter({ hasText: LONG_OUT_PROBE_SENSOR_ID });
      await expect(bannerLine).toContainText('with no reading in the last day');
      await expect(bannerLine).toContainText(LONG_OUT_REASON_WORDS);

      await page.goto(`/nodes/${NODE_SLUG}`);
      const probe = page
        .locator('.sensor')
        .filter({ hasText: LONG_OUT_PROBE_SENSOR_ID });
      await expect(probe).toContainText('no reading in the last day');
      await expect(probe.locator('.sensor__reason')).toContainText(
        LONG_OUT_REASON_WORDS,
      );
    });

    test('holds a spinner and placeholder cards on a report while it loads', async ({
      page,
    }) => {
      await holdReportRequests(page);
      const [runtime] = REPORT_TAB_PAGES;
      await page.goto(`/reports/${runtime.path}`);
      await expect(findLoadingAnnouncement(page, runtime)).toBeAttached();
      await expect(findReportSpinner(page)).toBeVisible();
      await expect(findPlaceholderCards(page).first()).toBeVisible();
      await expect(findReportCards(page)).toHaveCount(0);
    });

    test('moves to Zones and Hardware from the rail', async ({ page }) => {
      await findNavLink(page, 'Zones').click();
      await shouldShowPage(page, 'Zones');
      await expect(findZoneName(page)).toBeVisible();
      await expect(
        page.locator('.zone .history').filter({ hasText: 'Last 24 hours' }),
      ).toBeVisible();

      await findNavLink(page, 'Hardware').click();
      await shouldShowPage(page, 'Hardware');
      await expect(findNodeCard(page)).toBeVisible();
      await expect(findNavLink(page, 'Hardware')).toHaveAttribute(
        'aria-current',
        'page',
      );
    });
  });

  test.describe('on a phone', () => {
    test.use({ viewport: PHONE_VIEWPORT });

    test.beforeEach(({ page }) => openAppWithLiveFeed(page));

    test('hides the nav behind the menu button', async ({ page }) => {
      await expect(findLiveIndicator(page)).toHaveText('live');
      await expect(findNavLink(page, 'Zones')).toBeHidden();
      await expect(findMenuButton(page)).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    test('moves to Zones and Hardware from the menu, closing it each time', async ({
      page,
    }) => {
      await findMenuButton(page).click();
      await expect(findMenuButton(page)).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await findNavLink(page, 'Zones').click();
      await shouldShowPage(page, 'Zones');
      await expect(findMenuButton(page)).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(findZoneName(page)).toBeVisible();

      await findMenuButton(page).click();
      await findNavLink(page, 'Hardware').click();
      await shouldShowPage(page, 'Hardware');
      await expect(findMenuButton(page)).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(findNodeCard(page)).toBeVisible();
    });
  });

  for (const [screen, viewport] of [
    ['a desktop', DESKTOP_VIEWPORT],
    ['a phone', PHONE_VIEWPORT],
  ] as const) {
    test.describe(`with the burner stuck on, on ${screen}`, () => {
      test.use({ viewport });

      test('says the burner is still running after it was turned off', async ({
        page,
      }) => {
        await openAppWithLiveFeed(page, buildSystemStatusWithBurnerStuckOn);
        const banner = page.locator('temp-stuck-on-banner .banner');
        await expect(banner.getByRole('alert')).toHaveText(STUCK_ON_HEADLINE);
        await expect(banner).toContainText('CO₂ has risen 46 ppm');
      });
    });
  }

  test.describe('the Zones page', () => {
    test.use({ viewport: DESKTOP_VIEWPORT });

    async function openZonesPage(page: Page): Promise<Locator> {
      await findNavLink(page, 'Zones').click();
      await shouldShowPage(page, 'Zones');
      return page.locator('.zone').filter({ hasText: ZONE_DISPLAY_NAME });
    }

    test('offers to apply a rule template to a zone on the leader', async ({
      page,
    }) => {
      await openAppWithLiveFeed(page);
      const zone = await openZonesPage(page);
      await expect(
        zone.getByRole('button', { name: 'Apply a template' }),
      ).toBeVisible();
    });

    test('on a follower offers no template and says rules change on the leader', async ({
      page,
    }) => {
      await openAppWithLiveFeed(page, buildFollowerSystemStatus, {
        isFollower: true,
      });
      const zone = await openZonesPage(page);
      await expect(zone).toContainText(
        'Rules are changed on the leader, by applying a reviewed template.',
      );
      await expect(
        zone.getByRole('button', { name: 'Apply a template' }),
      ).toHaveCount(0);
    });
  });

  test.describe('the System page', () => {
    test.use({ viewport: DESKTOP_VIEWPORT });

    async function openSystemPage(page: Page): Promise<Locator> {
      await page.goto('/system');
      await shouldShowPage(page, 'System');
      return page.locator('temp-system-page');
    }

    test('offers the newer release with a fail-safe warning before it asks', async ({
      page,
    }) => {
      await openAppWithLiveFeed(page);
      const systemPage = await openSystemPage(page);
      await expect(systemPage).toContainText('0.5.0 is available.');
      await systemPage
        .getByRole('button', { name: 'Upgrade to 0.5.0' })
        .click();
      await expect(systemPage.getByRole('note')).toContainText('fail-safe');
    });

    test('through the hub shows the release read-only, with no Upgrade or Sync now', async ({
      page,
    }) => {
      await answerAsTheHub(page, HUB_SITE_CONTEXT);
      await openAppWithLiveFeed(page);
      const systemPage = await openSystemPage(page);
      await expect(systemPage).toContainText('0.5.0 is available.');
      await expect(systemPage).toContainText('read-only');
      await expect(systemPage.getByRole('button')).toHaveCount(0);
    });

    test('after a failed upgrade shows apt’s reason and what the machine still runs', async ({
      page,
    }) => {
      await openAppWithLiveFeed(page, buildSystemStatusAfterFailedUpgrade);
      const systemPage = await openSystemPage(page);
      await expect(systemPage).toContainText(FAILED_UPGRADE_REASON);
      await expect(systemPage).toContainText(
        'This controller still runs 0.4.0.',
      );
      await expect(
        systemPage.getByRole('link', { name: 'the steps in Packages' }),
      ).toBeVisible();
      await expect(
        systemPage.getByRole('button', { name: /roll/i }),
      ).toHaveCount(0);
    });

    test('after an old upgrade unit refused the release, explains it and offers the unit step', async ({
      page,
    }) => {
      await openAppWithLiveFeed(page, buildSystemStatusAfterOldUnitRefusal);
      const systemPage = await openSystemPage(page);
      await expect(systemPage).toContainText(
        'it is older than release requests, so nothing changed',
      );
      await expect(systemPage).not.toContainText(OLD_UNIT_REFUSAL_REASON);
      await expect(
        systemPage.getByRole('button', {
          name: 'Upgrade the upgrade unit, then 0.5.0',
        }),
      ).toBeVisible();
    });
  });
});
