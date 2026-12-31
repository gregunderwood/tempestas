import type { Locator, Page } from '@playwright/test';
import type { HealthReport } from '@tempestas/domain';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import type { StackApi } from '../support/stack';
import {
  offerRelease,
  putBackOldUpgradeUnit,
} from '../support/stand-in-release';
import { walkthrough } from '../support/walkthrough';

const RUNNING_RELEASE = '0.4.0';
const NEXT_RELEASE = '0.5.0';
const UPGRADE = `Upgrade to ${NEXT_RELEASE}`;
const UNIT_STEP = 'Upgrading the upgrade unit first';
const INSTALLED = `Installed ${NEXT_RELEASE}, was ${RUNNING_RELEASE}`;
const READY_CHECK_MILLISECONDS = 1_000;
const READY_CHECKS = 60;

function releaseCard(page: Page): Locator {
  return page.locator('mat-card.release-card');
}

function unitFirstNotice(page: Page): Locator {
  return releaseCard(page).locator('.unit-first');
}

function upgradeButton(page: Page): Locator {
  return releaseCard(page).locator('button').filter({ hasText: UPGRADE });
}

function upgradeProgress(page: Page): Locator {
  return releaseCard(page).getByRole('status');
}

async function isReady(stackApi: StackApi): Promise<boolean> {
  const release = (await stackApi.get<HealthReport>('/api/health')).release;
  return (
    release?.available?.version === NEXT_RELEASE &&
    release.upgradeUnit?.predatesReleaseRequests === true
  );
}

// The walkthrough opens on the page with the release offered and the old unit known, so it never waits for a read.
async function waitUntilReady(stackApi: StackApi): Promise<void> {
  for (let check = 0; check < READY_CHECKS; check += 1) {
    if (await isReady(stackApi)) return;
    await new Promise((resolve) =>
      setTimeout(resolve, READY_CHECK_MILLISECONDS),
    );
  }
  throw new Error(
    `The stack's server never offered ${NEXT_RELEASE} with v0.4.0's unit`,
  );
}

walkthrough({
  name: 'system-upgrade-old-unit',
  title: 'Upgrading a controller whose upgrade unit is still v0.4.0’s',
  startAt: '/system',
  prepare: async ({ stackApi }) => {
    await putBackOldUpgradeUnit();
    await offerRelease(stackApi, NEXT_RELEASE);
    await waitUntilReady(stackApi);
  },
  scenes: [
    scene(
      'An old upgrade unit',
      'This controller’s upgrade unit is v0.4.0’s, which refuses a release request.',
      [
        caption(
          `The controller runs ${RUNNING_RELEASE}, and its mirror offers ${NEXT_RELEASE}.`,
        ),
        emphasis(releaseCard),
        caption(
          'The page knows the unit is older than release requests, and says it upgrades the unit first.',
        ),
        emphasis(unitFirstNotice),
      ],
    ),
    scene('Upgrade it', 'One press: the unit first, then the whole release.', [
      click(upgradeButton),
      caption('The usual warning comes first, then the press is confirmed.'),
      click(upgradeButton),
      caption(
        'The server asks for the new upgrade unit alone, which restarts nothing.',
      ),
      waitFor(upgradeProgress, UNIT_STEP),
      emphasis(upgradeProgress),
      caption(
        'Once it is in, the server asks for the release: installing, restarting, reconnecting.',
      ),
      waitFor(upgradeProgress, INSTALLED, { timelapse: true }),
      caption(
        `The controller is on ${NEXT_RELEASE}, with no refusal shown and no reload.`,
      ),
      emphasis(releaseCard),
    ]),
  ],
});
