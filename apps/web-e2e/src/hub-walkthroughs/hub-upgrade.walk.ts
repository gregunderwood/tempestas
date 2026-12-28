import {
  caption,
  click,
  emphasis,
  scene,
  type Target,
  waitFor,
} from 'ptah/walkthrough';
import {
  changeLeaderHealth,
  startLeader,
  stopLeader,
} from '../support/fake-leaders';
import { offerHubRelease, startHubOn } from '../support/hub-host';
import {
  actAsOwner,
  grantViewer,
  OWNER_EMAIL,
  revokeViewer,
} from '../support/hub-owner';
import { signInAs } from '../support/hub-story';
import {
  enabledUpgradeButton,
  HUB_INSTALLED_WORDS,
  OFFERED_HUB_RELEASE,
  releaseCard,
  RUNNING_HUB_RELEASE,
  systemLink,
  upgradeProgress,
} from '../support/hub-system-targets';
import { changingFirst } from '../support/off-page-change';
import { walkthrough } from '../support/walkthrough';

const HUB_ADDRESS =
  process.env['HUB_WALKTHROUGH_BASE_URL'] ?? 'http://localhost:4300';
const OLD_CONTRACT_SITE = 'old-barn';
const SILENT_SITE = 'far-field';
const STATUS_WAIT_MILLISECONDS = 30_000;

const reasonsToWait: Target = (page) =>
  page.getByRole('note', { name: 'Why it waits' });
const reasonsWithoutOldBarn: Target = (page) =>
  reasonsToWait(page).filter({ hasNotText: 'Old barn' });
const backToSitesLink: Target = (page) =>
  page.getByRole('link', { name: 'Back to sites' });
const openOldBarnButton: Target = (page) =>
  page.getByRole('button', { name: 'Open Old barn' });
const siteName: Target = (page) => page.locator('.temp-brand');

walkthrough({
  name: 'hub-upgrade',
  title: 'Upgrading tempestas.app from its own System page',
  startAt: '/sign-in',
  prepare: async ({ browser }) => {
    await offerHubRelease(OFFERED_HUB_RELEASE);
    await startHubOn('container');
    await actAsOwner(browser, HUB_ADDRESS, (owner) =>
      grantViewer(owner, HUB_ADDRESS, OLD_CONTRACT_SITE, OWNER_EMAIL),
    );
  },
  // The hub walkthroughs share one stack, and the others expect the hub and every leader as the seed left them.
  cleanUp: async ({ browser }) => {
    await actAsOwner(browser, HUB_ADDRESS, (owner) =>
      revokeViewer(owner, HUB_ADDRESS, OLD_CONTRACT_SITE, OWNER_EMAIL),
    );
    await changeLeaderHealth(OLD_CONTRACT_SITE, {
      productVersion: '0.2.0',
      reportedFields: 'none',
    });
    await stopLeader(SILENT_SITE);
    await startHubOn('container');
  },
  scenes: [
    scene('Owen opens the hub’s System page', 'Only the hub’s owner has it.', [
      ...signInAs('Owen Owner'),
      emphasis(systemLink),
      click(systemLink, { navigates: true }),
      waitFor(reasonsToWait, 'Far field', {
        timeoutMilliseconds: STATUS_WAIT_MILLISECONDS,
      }),
      caption(
        `The hub runs ${RUNNING_HUB_RELEASE}, and ${OFFERED_HUB_RELEASE} is published and staged.`,
      ),
      emphasis(releaseCard),
    ]),
    scene(
      'It would lock two sites out',
      'So the button waits, and the page names them.',
      [
        caption(
          `Old barn still speaks a contract ${OFFERED_HUB_RELEASE} drops, and nobody can tell for Far field.`,
        ),
        emphasis(reasonsToWait),
      ],
    ),
    scene(
      'Both sites catch up',
      'Nobody reloads the page: the hub asks every site again and again.',
      [
        caption('Old barn is upgraded on its own System page.'),
        waitFor(
          changingFirst(
            () =>
              changeLeaderHealth(OLD_CONTRACT_SITE, {
                productVersion: '0.5.0',
                reportedFields: 'hub-contract-and-release',
              }),
            reasonsWithoutOldBarn,
          ),
          'Far field',
          { timeoutMilliseconds: STATUS_WAIT_MILLISECONDS },
        ),
        emphasis(reasonsToWait),
        caption('Far field comes back.'),
        waitFor(
          changingFirst(() => startLeader(SILENT_SITE), enabledUpgradeButton),
          'Upgrade',
          { timeoutMilliseconds: STATUS_WAIT_MILLISECONDS },
        ),
        emphasis(enabledUpgradeButton),
      ],
    ),
    scene(
      'Upgrade it',
      'One press, a warning first, then the page follows the upgrade through the restart.',
      [
        click(enabledUpgradeButton),
        caption('No site opens through the hub until it is back.'),
        emphasis(releaseCard),
        click(enabledUpgradeButton),
        caption(
          'nuwa takes the request, and the hub goes away and comes back.',
        ),
        waitFor(upgradeProgress, HUB_INSTALLED_WORDS, { timelapse: true }),
        caption('The page never reloaded.'),
        emphasis(releaseCard),
      ],
    ),
    scene(
      'Every site still opens',
      'Old barn, which would have been locked out, through the new release.',
      [
        click(backToSitesLink, { navigates: true }),
        click(openOldBarnButton, { navigates: true }),
        waitFor(siteName, 'Old barn'),
        emphasis(siteName),
      ],
    ),
  ],
});
