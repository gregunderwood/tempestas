import type { Locator, Page } from '@playwright/test';
import {
  caption,
  click,
  emphasis,
  scene,
  waitFor,
  type Scene,
} from 'ptah/walkthrough';

export interface FollowerNames {
  machineName: string;
  leaderName: string;
}

const READING_ARRIVES_WITHIN_MILLISECONDS = 30_000;
// node-stats says this the second a reading reaches the dashboard.
const JUST_READ = 'Read 0 s ago';

// Every step only looks, so the machine is left as it was found.
export function buildAFollowersWebAppScenes(names: FollowerNames): Scene[] {
  return [
    buildDashboardScene(names),
    buildZonesScene(names),
    buildDevicesScene(names),
    buildNodesScene(names),
  ];
}

function buildDashboardScene({
  machineName,
  leaderName,
}: FollowerNames): Scene {
  return scene(
    `${machineName} follows ${leaderName}`,
    'A second controller keeps its own copy of the history and shows the system.',
    [
      waitFor(headline, `Following ${leaderName}`),
      caption(
        `${machineName}’s own web app says it follows: ${leaderName} runs the rules, and changes are made there.`,
      ),
      emphasis(headline),
      waitFor(nodeCards, JUST_READ, {
        timeoutMilliseconds: READING_ARRIVES_WITHIN_MILLISECONDS,
      }),
      caption('Its readings are live: one has just arrived.'),
      emphasis(nodeCards),
    ],
  );
}

function buildZonesScene({ leaderName }: FollowerNames): Scene {
  return scene(
    'The zones, to look at',
    'Each zone shows its probes, its rules and its last day.',
    [
      click(linkTo('/zones'), { navigates: true }),
      waitFor(followerNotice, leaderName),
      caption(
        `The same notice heads every page with something to change: do it on ${leaderName}.`,
      ),
      emphasis(followerNotice),
      caption('There is no New zone here.'),
      emphasis(firstZoneCard),
    ],
  );
}

function buildDevicesScene({ leaderName }: FollowerNames): Scene {
  return scene(
    'The relays, to look at',
    'Each relay shows its state, with no way to switch it.',
    [
      click(linkTo('/devices'), { navigates: true }),
      waitFor(followerNotice, leaderName),
      caption(
        'No Add device, no Turn on or Turn off, no Edit. Whether the rules drive a relay is shown, but not offered.',
      ),
      emphasis(cards),
    ],
  );
}

function buildNodesScene({ machineName, leaderName }: FollowerNames): Scene {
  return scene(
    'The hardware, to look at',
    'Which controllers and agents are in the system, and what each one runs.',
    [
      click(linkTo('/nodes'), { navigates: true }),
      waitFor(followerNotice, leaderName),
      caption(`Agents are admitted and disabled on ${leaderName}, not here.`),
      emphasis(cards),
      click(linkTo(`/nodes/${machineName}`), { navigates: true }),
      waitFor(followerNotice, leaderName),
      caption(
        'Its own page still shows its zone, but moving it is left to the leader.',
      ),
      emphasis(zoneCard),
      caption(
        'Its settings can be read, not sent. The server refuses a change too, whichever page or program asks.',
      ),
      emphasis(configurationCard),
    ],
  );
}

function headline(page: Page): Locator {
  return page.locator('.hero__state');
}

function nodeCards(page: Page): Locator {
  return page.locator('.layout__nodes');
}

function followerNotice(page: Page): Locator {
  return page.locator('temp-follower-notice');
}

function firstZoneCard(page: Page): Locator {
  return page.locator('.zone').first();
}

function cards(page: Page): Locator {
  return page.locator('.temp-cards');
}

function zoneCard(page: Page): Locator {
  return page.locator('.zone-card');
}

function configurationCard(page: Page): Locator {
  return page.locator('temp-node-configuration-card');
}

function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}
