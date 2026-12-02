import type { Locator, Page } from '@playwright/test';
import { SIMULATED_PI } from '../support/simulated-pi';
import {
  caption,
  click,
  emphasis,
  scene,
  waitFor,
} from '../support/walkthrough/script';
import { walkthrough } from '../support/walkthrough/walkthrough';

const RUNNING_VERSION = '1.2.0';
const OFFERED_VERSION = '1.2.1';
const UPDATE = `Update to ${OFFERED_VERSION}`;
const ROLL_BACK = `Roll back to ${RUNNING_VERSION}`;

function softwareCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: 'Software' });
}

function softwareButton(label: string): (page: Page) => Locator {
  return (page) =>
    softwareCard(page).locator('button').filter({ hasText: label });
}

walkthrough({
  name: 'node-update',
  title: 'Updating a node from its page',
  startAt: `/nodes/${SIMULATED_PI}`,
  scenes: [
    scene(
      'Update the agent',
      'The page asks first, then follows the node through the update.',
      [
        caption(
          `sim-pi runs agent ${RUNNING_VERSION}, and ${OFFERED_VERSION} is offered.`,
        ),
        emphasis(softwareCard),
        click(softwareButton(UPDATE)),
        caption(
          'Before it starts, the page says the relays go to their fail-safe levels.',
        ),
        emphasis(softwareCard),
        click(softwareButton(UPDATE)),
        waitFor(softwareCard, `${UPDATE}: healthy`, { timelapse: true }),
        caption(`sim-pi came back healthy on ${OFFERED_VERSION}.`),
        emphasis(softwareCard),
      ],
    ),
    scene('Roll it back', 'The version it ran before is one press away.', [
      click(softwareButton(ROLL_BACK)),
      caption('A roll back asks first too.'),
      click(softwareButton(ROLL_BACK)),
      waitFor(softwareCard, `${ROLL_BACK}: healthy`, { timelapse: true }),
      caption(`Back on ${RUNNING_VERSION}, healthy.`),
      emphasis(softwareCard),
    ]),
  ],
});
