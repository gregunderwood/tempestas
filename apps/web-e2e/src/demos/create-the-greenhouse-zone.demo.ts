import type { Locator, Page } from '@playwright/test';
import { findDialog, findField } from '../support/dialog';
import { demo } from '../support/demo';
import { caption, click, emphasis, scene, type } from 'ptah/walkthrough';

const ZONE_NAME = 'Greenhouse';

function newZoneButton(page: Page): Locator {
  return page.getByRole('button', { name: 'New zone' });
}

function dialogInput(label: string): (page: Page) => Locator {
  return (page) => findField(page, label).locator('input');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

function greenhouseCard(page: Page): Locator {
  return page
    .locator('mat-card')
    .filter({ has: page.locator('.zone__name', { hasText: ZONE_NAME }) });
}

demo({
  name: 'create-the-greenhouse-zone',
  title: 'Creating the greenhouse zone',
  startAt: '/zones',
  scenes: [
    scene(
      'Create the greenhouse zone',
      'A zone is the space the rules look after.',
      [
        caption(
          'A zone is a space the rules look after, such as a greenhouse. This controller has none yet.',
        ),
        click(newZoneButton),
        type(dialogInput('Name'), ZONE_NAME),
        caption('The slug comes from the name.'),
        emphasis(dialogInput('Slug')),
        caption(
          'The timezone starts as the controller’s own, so day and night follow the local clock.',
        ),
        emphasis(dialogInput('Timezone')),
        click(dialogButton('Create')),
        caption(
          'Every rule in a new zone starts off, so the greenhouse drives nothing until a rule is turned on.',
        ),
        emphasis(greenhouseCard),
      ],
    ),
  ],
});
