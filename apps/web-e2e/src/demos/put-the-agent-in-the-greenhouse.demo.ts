import type { Locator, Page } from '@playwright/test';
import { findDialog } from '../support/dialog';
import { demo, readDemoMachineName } from '../support/demo';
import {
  caption,
  choose,
  click,
  emphasis,
  scene,
  waitFor,
} from 'ptah/walkthrough';

const MACHINE_NAME = readDemoMachineName(process.env['PTAH_BOX_URL']);
const ZONE_NAME = 'Greenhouse';

function zoneCard(page: Page): Locator {
  return page.locator('.zone-card');
}

function changeZoneButton(page: Page): Locator {
  return zoneCard(page).getByRole('button', { name: 'Change zone' });
}

function moveNote(page: Page): Locator {
  return findDialog(page).locator('.move-note');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

demo({
  name: 'put-the-agent-in-the-greenhouse',
  title: 'Putting the agent in the greenhouse zone',
  startAt: `/nodes/${MACHINE_NAME}`,
  scenes: [
    scene(
      'Put the agent in the greenhouse',
      "An agent's page says which zone its readings count for, and moves it.",
      [
        caption('Its readings count for no zone yet.'),
        emphasis(zoneCard),
        click(changeZoneButton),
        choose('Zone', ZONE_NAME),
        caption('Before saving, the page says which rules gain its readings.'),
        emphasis(moveNote),
        click(dialogButton('Save')),
        waitFor(zoneCard, `In ${ZONE_NAME}`),
        caption(
          'Its readings now count for the greenhouse, and the rules start evaluating.',
        ),
        emphasis(zoneCard),
      ],
    ),
  ],
});
