import {
  caption,
  click,
  emphasis,
  scene,
  type Target,
  waitFor,
} from 'ptah/walkthrough';
import { runHubCommand } from '../support/hub-command';
import { changingFirst } from '../support/off-page-change';
import { walkthrough } from '../support/walkthrough';

const RETIRED_SLUG = 'old-barn';
const RETIRED_NAME = 'Old barn';
// Where apps/hub/src/testing/seeded-leaders.ts has its fake leader answer.
const RETIRED_LEADER_ADDRESS = '127.0.0.4';
const LIST_PUSH_WAIT_MILLISECONDS = 30_000;

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const ownerAccount: Target = (page) =>
  page.getByRole('link', { name: /Owen Owner/ });
const sitesList: Target = (page) => page.getByRole('list', { name: 'Sites' });
const listWithoutRetiredSite: Target = (page) =>
  sitesList(page).filter({ hasNotText: RETIRED_NAME });

function siteNamed(displayName: string): Target {
  return (page) =>
    page.getByRole('listitem').filter({ hasText: displayName }).first();
}

let isRetiredSiteRemoved = false;

async function removeRetiredSite(): Promise<void> {
  await runHubCommand('remove-site', RETIRED_SLUG);
  isRetiredSiteRemoved = true;
}

// The hub walkthroughs share one stack, and the others expect every site the seed entered. Nobody but the owner sees this one.
async function enterRetiredSiteAgain(): Promise<void> {
  if (isRetiredSiteRemoved) {
    await runHubCommand(
      'add-site',
      RETIRED_SLUG,
      RETIRED_LEADER_ADDRESS,
      RETIRED_NAME,
    );
  }
}

walkthrough({
  name: 'hub-remove-site',
  title: 'A retired site leaves the hub, and the others stay',
  startAt: '/sign-in',
  cleanUp: enterRetiredSiteAgain,
  scenes: [
    scene(
      'Owen has a site he is about to retire',
      'Old barn’s controller is going away, but the hub still lists it.',
      [
        click(signInButton, { navigates: true }),
        click(ownerAccount, { navigates: true }),
        waitFor(siteNamed(RETIRED_NAME), RETIRED_NAME),
        emphasis(sitesList),
        caption('Old barn is still on the list, beside the sites that stay.'),
        emphasis(siteNamed(RETIRED_NAME)),
      ],
    ),
    scene(
      'He removes it with one command on the hub’s host',
      'Nobody reloads the page: the hub sees the site has gone and pushes the list.',
      [
        caption('In a shell on the hub’s host: remove-site old-barn'),
        waitFor(
          changingFirst(removeRetiredSite, listWithoutRetiredSite),
          'South greenhouse',
          { timeoutMilliseconds: LIST_PUSH_WAIT_MILLISECONDS },
        ),
        caption('Old barn is gone from the open page.'),
        emphasis(sitesList),
      ],
    ),
    scene(
      'Every other site is as it was',
      'Only the site he named was removed.',
      [
        caption('North greenhouse still says what it runs.'),
        emphasis(siteNamed('North greenhouse')),
        caption('So does every other site he kept.'),
        emphasis(siteNamed('South greenhouse')),
      ],
    ),
  ],
});
