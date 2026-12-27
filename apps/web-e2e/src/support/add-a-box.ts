import type { Locator, Page } from '@playwright/test';
import {
  caption,
  click,
  emphasis,
  scene,
  type,
  waitFor,
  type Scene,
} from 'ptah/walkthrough';
import { findDialog, findField } from './dialog';

export function buildAddABoxScenes(boxName: string): Scene[] {
  return [buildNameTheBoxScene(boxName), buildGetTheCommandScene(boxName)];
}

function buildNameTheBoxScene(boxName: string): Scene {
  return scene(
    'Name the box',
    'Add box is on the leader’s Nodes page: a name, and what the box is.',
    [
      click(addBoxButton),
      type(nameInput, boxName),
      caption(
        'Each kind that cannot be added yet says why, so no command is ever made that would not work.',
      ),
      emphasis(kinds),
    ],
  );
}

function buildGetTheCommandScene(boxName: string): Scene {
  return scene(
    'Get its command',
    'One command, with a code that works once and for a short time.',
    [
      click(dialogButton('Make its command')),
      waitFor(command, 'join'),
      caption(
        `This is what gets pasted on ${boxName}. Its code works once, and stops working at the time shown.`,
      ),
      emphasis(command),
    ],
  );
}

/** The walkthrough's ending: the code on screen no longer works, and the page no longer lists the box. */
export function buildCancelTheBoxScene(boxName: string): Scene {
  return scene(
    'Cancel it',
    'Until the box joins, cancelling it takes its code out of use at once.',
    [
      click(dialogButton('Cancel this box')),
      caption(
        `The code that was on screen no longer works, and ${boxName} left the list with no broker login made.`,
      ),
      emphasis(addBoxPanel),
    ],
  );
}

function addBoxPanel(page: Page): Locator {
  return page.locator('temp-add-box-panel');
}

function addBoxButton(page: Page): Locator {
  return addBoxPanel(page).locator('button').filter({ hasText: 'Add box' });
}

function nameInput(page: Page): Locator {
  return findField(page, 'Name').locator('input');
}

function kinds(page: Page): Locator {
  return findDialog(page).locator('mat-radio-group');
}

function command(page: Page): Locator {
  return findDialog(page).locator('.temp-command');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}
