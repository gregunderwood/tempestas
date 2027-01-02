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
  HUB_INSTALLED_WORDS,
  OFFERED_HUB_RELEASE,
  releaseCard,
  releaseNotes,
  RUNNING_HUB_RELEASE,
  systemLink,
  upgradeProgress,
} from '../support/hub-system-targets';
import { changingFirst } from '../support/off-page-change';
import { walkthrough } from '../support/walkthrough';

const STATUS_WAIT_MILLISECONDS = 30_000;

const syncNowButton: Target = (page) =>
  page.getByRole('button', { name: 'Sync now' });
const mirrorCard: Target = (page) =>
  page.locator('mat-card').filter({ has: syncNowButton(page) });

walkthrough({
  name: 'hub-upgrade-machine',
  title: 'Upgrading a hub installed from its package on a machine at home',
  startAt: '/sign-in',
  prepare: async () => {
    await changeLeaderHealth('old-barn', {
      productVersion: '0.5.0',
      reportedFields: 'hub-contract-and-release',
    });
    await startLeader('far-field');
    await offerHubRelease(RUNNING_HUB_RELEASE);
    await startHubOn('machine');
  },
  // The hub walkthroughs share one stack, and the others expect the hub and every leader as the seed left them.
  cleanUp: async () => {
    await changeLeaderHealth('old-barn', {
      productVersion: '0.2.0',
      reportedFields: 'none',
    });
    await stopLeader('far-field');
    await offerHubRelease(OFFERED_HUB_RELEASE);
    await startHubOn('container');
  },
  scenes: [
    scene(
      'The same page, on a machine at home',
      'Here the releases come from the machine’s own apt mirror.',
      [
        ...signInAs('Owen Owner'),
        click(systemLink, { navigates: true }),
        waitFor(releaseCard, 'up to date', {
          timeoutMilliseconds: STATUS_WAIT_MILLISECONDS,
        }),
        emphasis(releaseCard),
        caption('The mirror syncs once a day, or when asked.'),
        emphasis(mirrorCard),
      ],
    ),
    scene('Sync now', `The mirror fetches ${OFFERED_HUB_RELEASE}.`, [
      click(syncNowButton),
      waitFor(
        changingFirst(() => offerHubRelease(OFFERED_HUB_RELEASE), releaseCard),
        `${OFFERED_HUB_RELEASE} is available`,
        { timeoutMilliseconds: STATUS_WAIT_MILLISECONDS },
      ),
      caption(
        'Every site speaks a contract it serves, so nothing holds it up.',
      ),
      emphasis(releaseNotes),
    ]),
    scene(
      'Upgrade it',
      'The machine’s upgrade unit installs the release, with every other tempestas package there.',
      [
        click(enabledUpgradeButton),
        emphasis(releaseCard),
        click(enabledUpgradeButton),
        caption('The page follows the unit through the hub’s restart.'),
        waitFor(upgradeProgress, HUB_INSTALLED_WORDS, { timelapse: true }),
        emphasis(releaseCard),
      ],
    ),
  ],
});
