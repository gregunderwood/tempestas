import type { Locator, Page } from '@playwright/test';
import { findDialog } from '../support/dialog';
import { demo, readDemoBoxName } from '../support/demo';
import {
  caption,
  choose,
  click,
  emphasis,
  scene,
  waitFor,
} from 'ptah/walkthrough';

const BOX_NAME = readDemoBoxName(process.env['PTAH_BOX_URL']);
const SENSOR = 'SCD4x (CO₂, temperature, humidity)';
const SEND_ANSWERED_WITHIN_MILLISECONDS = 60_000;

function boxCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: `${BOX_NAME} ·` });
}

function boxStatus(page: Page): Locator {
  return boxCard(page).locator('mat-chip').first();
}

function boxCardButton(label: string): (page: Page) => Locator {
  return (page) => boxCard(page).locator('button').filter({ hasText: label });
}

function configurationCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: 'Edit sensor' });
}

function configurationButton(label: string): (page: Page) => Locator {
  return (page) =>
    configurationCard(page)
      .locator('button')
      .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
}

function configurationStatus(page: Page): Locator {
  return configurationCard(page).locator('mat-card-subtitle');
}

function sensorLine(page: Page): Locator {
  return configurationCard(page).locator('p.sensor');
}

function confirmation(page: Page): Locator {
  return configurationCard(page).locator('.confirm');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

demo({
  name: 'admit-the-box',
  title: 'Admitting the controller’s own agent and choosing its sensor',
  startAt: '/nodes',
  scenes: [
    scene(
      'The agent waits to be admitted',
      'It started bare at install, and nothing is let in automatically.',
      [
        caption(
          'The install started this controller’s own agent. It is here, but pending: its readings are discarded until a person admits it.',
        ),
        emphasis(boxCard),
      ],
    ),
    scene(
      'Admit it',
      'Every agent that commands or reports is let in by a person.',
      [
        click(boxCardButton('Admit')),
        waitFor(boxStatus, 'admitted'),
        caption('Admitted. It still has no sensor and claims no pin.'),
        emphasis(boxCard),
      ],
    ),
    scene(
      'Choose its sensor',
      'Saved on the server first; nothing reaches the agent yet.',
      [
        click((page) => boxCard(page).getByRole('link', { name: BOX_NAME }), {
          navigates: true,
        }),
        click(configurationButton('Edit sensor')),
        caption(
          'This controller has an SCD4x on its I2C bus: CO₂, temperature and humidity.',
        ),
        choose('Sensor', SENSOR),
        click(dialogButton('Save')),
        caption('Saved, but not sent: the agent still runs bare.'),
        emphasis(sensorLine),
      ],
    ),
    scene(
      'Send it to the agent',
      'The agent restarts to apply it, and answers once it runs.',
      [
        click(configurationButton('Send to agent')),
        caption('Before anything is sent, the page says what will change.'),
        emphasis(confirmation),
        click(configurationButton('Send')),
        waitFor(configurationStatus, 'up to date', {
          timelapse: true,
          timeoutMilliseconds: SEND_ANSWERED_WITHIN_MILLISECONDS,
        }),
        caption(
          'The agent runs revision 1 with its sensor, and readings start.',
        ),
        emphasis(configurationStatus),
      ],
    ),
  ],
});
