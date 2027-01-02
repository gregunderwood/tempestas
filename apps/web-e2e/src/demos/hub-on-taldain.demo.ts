import { test, type Locator, type Page } from '@playwright/test';
import { basename } from 'node:path';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import {
  demo,
  readOwnerHubSessionFile,
  readTunnelledMachineName,
  requireOwnerHubSession,
  skipUnlessTunnelled,
} from '../support/demo';

const SITE_SLUG = readTunnelledMachineName();
// Named by its file, since a demo never spells out a host name.
const DEMO_NAME = basename(__filename, '.demo.ts');
const HUB_PORT = 7100;
const READING_ARRIVES_WITHIN_MILLISECONDS = 30_000;
// node-stats says this the second a reading reaches the dashboard.
const JUST_READ = 'Read 0 s ago';

// Google refuses a browser under automation, so the owner signs in in a plain window first and the recording starts on his session.
test.use({ storageState: readOwnerHubSessionFile() });
skipUnlessTunnelled(SITE_SLUG);
requireOwnerHubSession();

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
  title: 'Signed in to the controller’s own hub, opening its dashboard',
  startAt: '/sites',
  scenes: [
    scene(
      'The hub on the controller itself',
      'Installed from the release beside the controller, reached through an SSH tunnel.',
      [
        caption(
          `This is the hub installed on ${SITE_SLUG}, reached from the laptop through an SSH tunnel at localhost:${HUB_PORT}.`,
        ),
        caption(
          'The owner signed in with Google in his own Chrome window just before this recording, since Google refuses a browser under automation. Only the hub’s own session was carried over.',
        ),
        waitFor(sitesList, SITE_SLUG),
        caption(
          `Signed in as ${SITE_SLUG}’s owner, with ${SITE_SLUG} among the sites.`,
        ),
        emphasis(siteRow),
      ],
    ),
    scene(
      'Open the controller’s own dashboard as a site',
      'The hub hands the browser a single-use ticket for the site’s own address.',
      [
        click(openSiteButton, { navigates: true }),
        caption(
          `${SITE_SLUG}’s live dashboard, served through its hub at ${SITE_SLUG}.localhost:${HUB_PORT}.`,
        ),
        waitFor(dashboard, JUST_READ, {
          timeoutMilliseconds: READING_ARRIVES_WITHIN_MILLISECONDS,
        }),
        caption(
          'A reading from the controller has just arrived over the socket.',
        ),
        emphasis(dashboard),
      ],
    ),
  ],
});
