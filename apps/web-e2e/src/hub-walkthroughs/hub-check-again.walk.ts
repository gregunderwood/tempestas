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
import { signInAs } from '../support/hub-story';
import {
  enabledUpgradeButton,
  OFFERED_HUB_RELEASE,
  reasonsToWait,
  systemLink,
} from '../support/hub-system-targets';
import { changingFirst } from '../support/off-page-change';
import { walkthrough } from '../support/walkthrough';

const OLD_CONTRACT_SITE = 'old-barn';
const SILENT_SITE = 'far-field';
// Longer than the recording, so only the press can clear the reason.
const SITE_HEALTH_INTERVAL_SECONDS = 600;
const STATUS_WAIT_MILLISECONDS = 30_000;
const CHECK_WAIT_MILLISECONDS = 5_000;

const checkAgainButton: Target = (page) =>
  page.getByRole('button', { name: 'Check again' });
const lastChecked: Target = (page) =>
  page.locator('.site-check').getByText('Last checked');

walkthrough({
  name: 'hub-check-again',
  title: 'Checking a site again once it is back',
  startAt: '/sign-in',
  prepare: async () => {
    await offerHubRelease(OFFERED_HUB_RELEASE);
    await stopLeader(SILENT_SITE);
    await changeLeaderHealth(OLD_CONTRACT_SITE, {
      productVersion: '0.5.0',
      reportedFields: 'hub-contract-and-release',
    });
    await startHubOn('container', {
      siteHealthIntervalSeconds: SITE_HEALTH_INTERVAL_SECONDS,
    });
  },
  // The hub walkthroughs share one stack, and the others expect the hub and every leader as the seed left them.
  cleanUp: async () => {
    await changeLeaderHealth(OLD_CONTRACT_SITE, {
      productVersion: '0.2.0',
      reportedFields: 'none',
    });
    await stopLeader(SILENT_SITE);
    await startHubOn('container');
  },
  scenes: [
    scene(
      'The upgrade waits for Far field',
      'The hub could not reach it, so the button is off.',
      [
        ...signInAs('Owen Owner'),
        click(systemLink, { navigates: true }),
        waitFor(reasonsToWait, 'cannot reach Far field', {
          timeoutMilliseconds: STATUS_WAIT_MILLISECONDS,
        }),
        emphasis(reasonsToWait),
        caption('The page says when the hub last checked.'),
        emphasis(lastChecked),
      ],
    ),
    scene(
      'Far field comes back',
      'The hub has not looked since, so the page still shows the older check.',
      [
        waitFor(
          changingFirst(() => startLeader(SILENT_SITE), reasonsToWait),
          'cannot reach Far field',
        ),
        caption(
          'Its next look is minutes away. The time says how old this is.',
        ),
        emphasis(lastChecked),
      ],
    ),
    scene(
      'Owen presses Check again',
      'The hub asks every site at once, and Far field answers.',
      [
        click(checkAgainButton),
        waitFor(enabledUpgradeButton, 'Upgrade', {
          timeoutMilliseconds: CHECK_WAIT_MILLISECONDS,
        }),
        caption('The reason is gone, and the upgrade can be pressed.'),
        emphasis(enabledUpgradeButton),
      ],
    ),
  ],
});
