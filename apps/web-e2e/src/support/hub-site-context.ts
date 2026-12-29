import type { Page } from '@playwright/test';
import { SITE_CONTEXT_PATH, type HubSiteContext } from '@tempestas/domain';

/** Answers the hub's context path as the hub does, so the dashboard behaves as it does when opened through it. */
export async function answerAsTheHub(
  page: Page,
  context: HubSiteContext,
): Promise<void> {
  await page.route(`**${SITE_CONTEXT_PATH}`, (route) =>
    route.fulfill({ json: context }),
  );
}
