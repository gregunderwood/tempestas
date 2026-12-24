import {
  caption,
  click,
  emphasis,
  scene,
  type Step,
  type Target,
  waitFor,
} from 'ptah/walkthrough';
import {
  changeLeaderHealth,
  startLeader,
  stopLeader,
} from '../support/fake-leaders';
import { walkthrough } from '../support/walkthrough';

const UPGRADING_SITE = 'south-greenhouse';
const STOPPING_SITE = 'east-greenhouse';
const HEALTH_READ_WAIT_MILLISECONDS = 20_000;

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const sitesList: Target = (page) => page.getByRole('list', { name: 'Sites' });

function account(name: string): Target {
  return (page) => page.getByRole('link', { name: new RegExp(name) });
}

function statusOf(displayName: string): Target {
  return (page) =>
    page
      .getByRole('listitem')
      .filter({ hasText: displayName })
      .locator('.site-status');
}

// ptah has no step that acts off the page, so the change starts when the recorder first looks for what it changes.
function changingFirst(change: () => Promise<void>, target: Target): Target {
  let hasChanged = false;
  return (page) => {
    if (!hasChanged) {
      hasChanged = true;
      void change().catch((error: unknown) =>
        console.error(`The fake leader change failed: ${String(error)}`),
      );
    }
    return target(page);
  };
}

function signInAs(name: string): Step[] {
  return [
    click(signInButton, { navigates: true }),
    click(account(name), { navigates: true }),
  ];
}

walkthrough({
  name: 'hub-site-versions',
  title:
    'The sites list says what each site runs, and keeps up as sites change',
  startAt: '/sign-in',
  // The hub walkthroughs share one stack, and the others expect every leader as the seed left it.
  cleanUp: async () => {
    await changeLeaderHealth(UPGRADING_SITE, {
      productVersion: '0.3.0',
      availableRelease: '0.4.0',
    });
    await startLeader(STOPPING_SITE);
  },
  scenes: [
    scene(
      'Owen opens the sites list',
      'The hub reads each site’s health over the tailnet, and the list says what it found.',
      [
        ...signInAs('Owen Owner'),
        waitFor(statusOf('North greenhouse'), '0.4.0 available'),
        emphasis(sitesList),
        caption(
          'A site a release behind, with the release its box can install.',
        ),
        emphasis(statusOf('North greenhouse')),
        caption('A leader too old to say whether a release is waiting.'),
        emphasis(statusOf('Old barn')),
        caption(
          'A leader on 0.4.0, which names its contract but not yet its release.',
        ),
        emphasis(statusOf('West greenhouse')),
        caption(
          'And one the hub has not reached for hours: no version shown as if current.',
        ),
        emphasis(statusOf('Far field')),
      ],
    ),
    scene(
      'South greenhouse moves to 0.4.0',
      'Nobody reloads the page: the hub sees the new release and pushes the list.',
      [
        caption('South greenhouse installs 0.4.0 while the page stays open.'),
        waitFor(
          changingFirst(
            () =>
              changeLeaderHealth(UPGRADING_SITE, {
                productVersion: '0.4.0',
                availableRelease: null,
              }),
            statusOf('South greenhouse'),
          ),
          '0.4.0 · up to date',
          { timeoutMilliseconds: HEALTH_READ_WAIT_MILLISECONDS },
        ),
        emphasis(statusOf('South greenhouse')),
      ],
    ),
    scene(
      'East greenhouse goes quiet',
      'Its leader stops answering, and the list says when it was last seen.',
      [
        caption('East greenhouse’s leader stops answering.'),
        waitFor(
          changingFirst(
            () => stopLeader(STOPPING_SITE),
            statusOf('East greenhouse'),
          ),
          'Not seen since',
          { timeoutMilliseconds: HEALTH_READ_WAIT_MILLISECONDS },
        ),
        emphasis(statusOf('East greenhouse')),
      ],
    ),
  ],
});
