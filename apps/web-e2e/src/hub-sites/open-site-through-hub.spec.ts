import { expect, test, type Page, type Request } from '@playwright/test';
import { HUB_PAGE_PATHS, SITE_CONTEXT_PATH } from '@tempestas/domain';
import { actAsOwner, revokeVisitor } from '../support/hub-owner';

const SITE_SLUG = 'north-greenhouse';
const SITE_DISPLAY_NAME = 'North greenhouse';
const VISITOR_NAME = 'Vera Visitor';
// The fake leader steps CO2 by 3 ppm every three seconds and comes back round every 30.
const HIGHEST_FAKE_CO2 = '839';
const READING_CYCLE_WAIT_MILLISECONDS = 45_000;
const DISCONNECT_WAIT_MILLISECONDS = 15_000;

const hubAddress = readHubAddress();

function readHubAddress(): string {
  const address = process.env['HUB_SITE_CHECK_BASE_URL'];
  if (!address) {
    throw new Error(
      'HUB_SITE_CHECK_BASE_URL is not set: run these through tools/hub-site-check.sh',
    );
  }
  return address;
}

async function signInAs(page: Page, name: string): Promise<void> {
  await page.goto(HUB_PAGE_PATHS.signIn);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByRole('link', { name: new RegExp(name) }).click();
  await page.waitForURL(`**${HUB_PAGE_PATHS.sites}`);
}

async function openSite(page: Page, displayName: string): Promise<void> {
  await page.getByRole('button', { name: `Open ${displayName}` }).click();
  await page.waitForURL((address) => address.hostname.startsWith(SITE_SLUG));
}

function isSiteContextRequest(request: Request): boolean {
  return new URL(request.url()).pathname === SITE_CONTEXT_PATH;
}

// Whatever dashboard sits behind the hub, newest or the last released, the hub must serve what it asks for.
test.describe.serial('a site opened through the hub', () => {
  let page: Page;
  let hasAskedForSiteContext = false;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage({ baseURL: hubAddress });
    page.on('request', (request) => {
      hasAskedForSiteContext ||= isSiteContextRequest(request);
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('loads the dashboard at the site’s own address', async () => {
    await signInAs(page, VISITOR_NAME);
    await openSite(page, SITE_DISPLAY_NAME);
    await expect(page.locator('main')).toBeVisible();
  });

  test('brings readings in over the socket', async () => {
    await expect(page.locator('main')).toContainText(HIGHEST_FAKE_CO2, {
      timeout: READING_CYCLE_WAIT_MILLISECONDS,
    });
  });

  test('answers the site context to a dashboard that asks for it', async () => {
    test.skip(
      !hasAskedForSiteContext,
      `This dashboard predates ${SITE_CONTEXT_PATH}, so there is nothing to answer.`,
    );
    const throughTheHub = page.getByRole('group', { name: 'Through the hub' });
    await expect(
      throughTheHub.getByRole('link', { name: 'All sites' }),
    ).toHaveAttribute('href', new URL(HUB_PAGE_PATHS.sites, hubAddress).href);
  });

  test('closes the socket on revoke and refuses a reload', async ({
    browser,
  }) => {
    await actAsOwner(browser, hubAddress, (owner) =>
      revokeVisitor(owner, hubAddress, SITE_SLUG),
    );
    await expect(page.locator('main')).toContainText('Offline', {
      timeout: DISCONNECT_WAIT_MILLISECONDS,
    });
    await page.reload();
    await expect(page.locator('mat-card')).toContainText(
      'You can no longer view this site',
    );
  });
});
