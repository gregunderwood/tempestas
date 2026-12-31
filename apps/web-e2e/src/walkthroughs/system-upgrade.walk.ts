import type { Locator, Page } from '@playwright/test';
import type { HealthReport } from '@tempestas/domain';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import type { StackApi } from '../support/stack';
import { offerRelease } from '../support/stand-in-release';
import { walkthrough } from '../support/walkthrough';

const RUNNING_RELEASE = '0.4.0';
const NEXT_RELEASE = '0.5.0';
const UPGRADE = `Upgrade to ${NEXT_RELEASE}`;
const INSTALLED = `Installed ${NEXT_RELEASE}, was ${RUNNING_RELEASE}`;
const OFFER_CHECK_MILLISECONDS = 1_000;
const OFFER_CHECKS = 60;

function releaseCard(page: Page): Locator {
  return page.locator('mat-card.release-card');
}

function releaseNotes(page: Page): Locator {
  return page.getByRole('region', { name: 'Release notes' });
}

function upgradeButton(page: Page): Locator {
  return releaseCard(page).locator('button').filter({ hasText: UPGRADE });
}

function upgradeProgress(page: Page): Locator {
  return releaseCard(page).getByRole('status');
}

async function isNextReleaseOffered(stackApi: StackApi): Promise<boolean> {
  const health = await stackApi.get<HealthReport>('/api/health');
  return health.release?.available?.version === NEXT_RELEASE;
}

// The walkthrough opens on the page with the release already offered, so it never waits for the server's read.
async function waitUntilNextReleaseOffered(stackApi: StackApi): Promise<void> {
  for (let check = 0; check < OFFER_CHECKS; check += 1) {
    if (await isNextReleaseOffered(stackApi)) return;
    await new Promise((resolve) =>
      setTimeout(resolve, OFFER_CHECK_MILLISECONDS),
    );
  }
  throw new Error(`The stack's server never offered ${NEXT_RELEASE}`);
}

walkthrough({
  name: 'system-upgrade',
  title: 'Upgrading the controller from its System page',
  startAt: '/system',
  prepare: async ({ stackApi }) => {
    await offerRelease(stackApi, NEXT_RELEASE);
    await waitUntilNextReleaseOffered(stackApi);
  },
  scenes: [
    scene(
      'A newer release',
      'The page reads what the controller’s own mirror offers, with its notes.',
      [
        caption(
          `This controller runs ${RUNNING_RELEASE}, and its mirror offers ${NEXT_RELEASE}.`,
        ),
        emphasis(releaseCard),
        caption('The release’s notes come with it, as the mirror synced them.'),
        emphasis(releaseNotes),
      ],
    ),
    scene(
      'Upgrade it',
      'One press, a warning first, then the page follows the upgrade live.',
      [
        click(upgradeButton),
        caption(
          'Before it asks, the page says the relays may go to their fail-safe levels.',
        ),
        emphasis(releaseCard),
        click(upgradeButton),
        caption(
          'It follows the upgrade over the socket: installing, the server restarting, reconnecting.',
        ),
        waitFor(upgradeProgress, INSTALLED, { timelapse: true }),
        caption(
          `The server came back on ${NEXT_RELEASE}, and the page never reloaded.`,
        ),
        emphasis(releaseCard),
      ],
    ),
  ],
});
