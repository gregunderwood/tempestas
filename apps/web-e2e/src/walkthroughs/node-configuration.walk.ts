import type { Locator, Page } from '@playwright/test';
import { findDialog } from '../support/dialog';
import {
  SIMULATED_PI,
  addLoadWithoutCutOffChoice,
  findConfigurationCard,
  readStartingState,
  sendStartingStateBack,
  type StartingState,
} from '../support/simulated-pi';
import { removeDevicesNamedFrom } from '../stack/test-devices';
import {
  caption,
  choose,
  click,
  emphasis,
  scene,
  type,
  waitFor,
} from '../support/walkthrough/script';
import { walkthrough } from '../support/walkthrough/walkthrough';

const DEVICE_NAME_PREFIX = 'Walkthrough';
const FAN = `${DEVICE_NAME_PREFIX} fan`;
const FAN_PIN = 17;
const ANSWER_TIMEOUT_MILLISECONDS = 30_000;

let startingState: StartingState = { pins: [], sensor: { kind: 'none' } };

function inConfigurationCard(text: string): (page: Page) => Locator {
  return (page) =>
    findConfigurationCard(page).locator('button').filter({ hasText: text });
}

function fanLine(page: Page): Locator {
  return findConfigurationCard(page)
    .locator('li.line')
    .filter({ hasText: FAN });
}

function sendRow(page: Page): Locator {
  return findConfigurationCard(page).locator('.actions');
}

function sensorLine(page: Page): Locator {
  return findConfigurationCard(page).locator('p.sensor');
}

function confirmation(page: Page): Locator {
  return findConfigurationCard(page).locator('.confirm');
}

function configurationStatus(page: Page): Locator {
  return findConfigurationCard(page).locator('mat-card-subtitle');
}

function latestSend(page: Page): Locator {
  return findConfigurationCard(page).locator('.sends li').first();
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}

function sampleEveryField(page: Page): Locator {
  return findDialog(page)
    .locator('mat-form-field')
    .filter({ hasText: 'Sample every' })
    .locator('input');
}

walkthrough({
  name: 'node-configuration',
  title: 'Configuring a node from its page',
  startAt: `/nodes/${SIMULATED_PI}`,
  prepare: async ({ stackApi }) => {
    await removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX);
    startingState = await readStartingState(stackApi);
    await addLoadWithoutCutOffChoice(stackApi, { name: FAN, pin: FAN_PIN });
  },
  cleanUp: ({ stackApi, browser, baseURL }) =>
    sendStartingStateBack(
      stackApi,
      browser,
      baseURL,
      startingState,
      DEVICE_NAME_PREFIX,
    ),
  scenes: [
    scene(
      'Every load needs a cut-off choice',
      'The node holds each relay line at a level while it is cut off from the server.',
      [
        caption(
          'A fan was added on sim-pi, but nobody has said what it does while the node is cut off.',
        ),
        emphasis(fanLine),
        caption('So Send to node stays off until that choice is made.'),
        emphasis(sendRow),
      ],
    ),
    scene(
      'Choose the cut-off level',
      'The choice belongs to the device, so it is made on the devices page.',
      [
        caption('It is set on the devices page.'),
        click(
          (page) =>
            findConfigurationCard(page).getByRole('link', {
              name: 'devices page',
            }),
          { navigates: true },
        ),
        click((page) =>
          page
            .locator('mat-card')
            .filter({ hasText: FAN })
            .locator('button')
            .filter({ hasText: 'Edit' }),
        ),
        caption('Off while cut off: the fan stops if sim-pi loses the server.'),
        choose('While the node is cut off', 'Off'),
        click(dialogButton('Save')),
        click(linkTo('/nodes'), { navigates: true }),
        click(linkTo(`/nodes/${SIMULATED_PI}`), { navigates: true }),
        caption(
          'Back on the node, the fan now says what it does when cut off.',
        ),
        emphasis(fanLine),
      ],
    ),
    scene(
      'Set the sensor',
      'Saved on the server first; nothing reaches the node yet.',
      [
        click(inConfigurationCard('Edit sensor')),
        caption('A simulated sensor, sampled every 10 seconds.'),
        choose('Sensor', 'Simulated'),
        type(sampleEveryField, '10'),
        click(dialogButton('Save')),
        caption(
          'Saved here, but not sent: the node still runs its old settings.',
        ),
        emphasis(sensorLine),
      ],
    ),
    scene(
      'See what a send claims',
      'A confirmation lists every line the node will claim and what each risks.',
      [
        click(inConfigurationCard('Send to node')),
        caption(
          'Before anything is sent, the page says exactly what sim-pi will claim and what it risks.',
        ),
        emphasis(confirmation),
      ],
    ),
    scene(
      'Send, and follow it to up to date',
      'The node answers when its new settings run.',
      [
        caption(
          'Sending restarts the agent on sim-pi, which answers once the new settings run.',
        ),
        click(inConfigurationCard('Send')),
        waitFor(configurationStatus, 'up to date', {
          timelapse: true,
          timeoutMilliseconds: ANSWER_TIMEOUT_MILLISECONDS,
        }),
        caption('sim-pi now runs the new revision: up to date.'),
        emphasis(configurationStatus),
        caption('The send is listed as accepted.'),
        emphasis(latestSend),
      ],
    ),
  ],
});
