import { test, type Locator, type Page } from '@playwright/test';
import { basename } from 'node:path';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import {
  demo,
  readTunnelledBoxName,
  skipUnlessTunnelled,
} from '../support/demo';

const SITE_SLUG = readTunnelledBoxName();
// Named by its file, since a demo never spells out a host name.
const DEMO_NAME = basename(__filename, '.demo.ts');
const HUB_PORT = 7100;
const OWNER_SIGNS_IN_WITHIN_MILLISECONDS = 5 * 60_000;
const READING_ARRIVES_WITHIN_MILLISECONDS = 30_000;
// node-stats says this the second a reading reaches the dashboard.
const JUST_READ = 'Read 0 s ago';

// The owner types his own password and second step at Google, so he needs a window he can see.
// The walkthrough finds a wait's target within the action timeout, before the wait's own timeout starts.
test.use({
  headless: false,
  actionTimeout: OWNER_SIGNS_IN_WITHIN_MILLISECONDS,
});
skipUnlessTunnelled(SITE_SLUG);

function signInCard(page: Page): Locator {
  return page.locator('mat-card');
}

function signInButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Sign in with Google' });
}

function sitesList(page: Page): Locator {
  return page.getByRole('list', { name: 'Sites' });
}

function siteRow(page: Page): Locator {
  return sitesList(page).locator('li').filter({ hasText: SITE_SLUG });
}

function openSiteButton(page: Page): Locator {
  return siteRow(page).getByRole('button', { name: /^Open / });
}

function dashboard(page: Page): Locator {
  return page.locator('main');
}

demo({
  name: DEMO_NAME,
  title: 'Signing in to the box’s own hub and opening its dashboard',
  startAt: '/sign-in',
  scenes: [
    scene(
      'The hub on the box itself',
      'Installed from the release beside the controller, reached through an SSH tunnel.',
      [
        caption(
          `This is the hub installed on ${SITE_SLUG}, reached from the laptop through an SSH tunnel at localhost:${HUB_PORT}.`,
        ),
        emphasis(signInCard),
        caption(
          'Next is Google’s own sign-in. The owner types his password and second step himself, and nothing here is a stand-in.',
        ),
        click(signInButton, { navigates: true }),
      ],
    ),
    scene(
      'The owner signs in with Google',
      'The recording waits for as long as Google’s sign-in takes.',
      [
        waitFor(sitesList, SITE_SLUG, {
          timelapse: true,
          timeoutMilliseconds: OWNER_SIGNS_IN_WITHIN_MILLISECONDS,
        }),
        caption(
          `Back at ${SITE_SLUG}’s hub, signed in as its owner, with ${SITE_SLUG} among the sites.`,
        ),
        emphasis(siteRow),
      ],
    ),
    scene(
      'Open the box’s own dashboard as a site',
      'The hub hands the browser a single-use ticket for the site’s own address.',
      [
        click(openSiteButton, { navigates: true }),
        caption(
          `${SITE_SLUG}’s live dashboard, served through its hub at ${SITE_SLUG}.localhost:${HUB_PORT}.`,
        ),
        waitFor(dashboard, JUST_READ, {
          timeoutMilliseconds: READING_ARRIVES_WITHIN_MILLISECONDS,
        }),
        caption('A reading from the box has just arrived over the socket.'),
        emphasis(dashboard),
      ],
    ),
  ],
});
