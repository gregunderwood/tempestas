import type { Locator, Page } from '@playwright/test';
import type { WaitingBox } from '@tempestas/domain';
import {
  caption,
  click,
  emphasis,
  scene,
  type,
  waitFor,
  type Scene,
} from 'ptah/walkthrough';
import { findDialog } from './dialog';
import { dialogButton, dialogInput } from './page-targets';
import type { StackApi } from './stack';

export async function cancelWaitingBoxes(stackApi: StackApi): Promise<void> {
  for (const box of await stackApi.get<WaitingBox[]>('/api/boxes')) {
    await stackApi.delete(`/api/boxes/${box.id}`);
  }
}

export function buildAddABoxScenes(boxName: string): Scene[] {
  return [buildNameTheBoxScene(boxName), buildGetTheCommandScene(boxName)];
}

function buildNameTheBoxScene(boxName: string): Scene {
  return scene(
    'Name the box',
    'Add box is on the leader’s Nodes page: a name, and what the box is.',
    [
      click(addBoxButton),
      type(dialogInput('Name'), boxName),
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

export function buildReplaceABoxScenes(nodeName: string): Scene[] {
  return [
    buildNameTheReplacedNodeScene(nodeName),
    buildConfirmReplacingScene(nodeName),
    buildKeepTheOldBoxScene(nodeName),
  ];
}

function buildNameTheReplacedNodeScene(nodeName: string): Scene {
  return scene(
    'Use the name it had',
    `${nodeName}’s card was reflashed, so the box is blank. Add it under the same name.`,
    [
      click(addBoxButton),
      type(dialogInput('Name'), nodeName),
      caption(
        'A node already has this name, so the page says what would be cut off, what is kept, and that the new box holds no relay lines yet.',
      ),
      emphasis(replaceNotice),
    ],
  );
}

function buildConfirmReplacingScene(nodeName: string): Scene {
  return scene(
    'Confirm it',
    'No command is made for a name that is taken until this is ticked.',
    [
      click(replaceConfirmation),
      click(dialogButton('Make its command')),
      waitFor(command, 'join'),
      caption(
        `The command is made. Nothing has happened to ${nodeName} yet: the old box is cut off only when this code is used.`,
      ),
      emphasis(command),
    ],
  );
}

function buildKeepTheOldBoxScene(nodeName: string): Scene {
  return scene(
    'Change your mind',
    'Until the code is used, cancelling leaves everything as it was.',
    [
      click(dialogButton('Cancel this box')),
      caption(
        `The code no longer works, and ${nodeName} is still the box it was, connected throughout.`,
      ),
      emphasis(nodeCard(nodeName)),
    ],
  );
}

function nodeCard(nodeName: string): (page: Page) => Locator {
  return (page) => page.locator('mat-card').filter({ hasText: nodeName });
}

function addBoxPanel(page: Page): Locator {
  return page.locator('temp-add-box-panel');
}

function addBoxButton(page: Page): Locator {
  return addBoxPanel(page).locator('button').filter({ hasText: 'Add box' });
}

function replaceNotice(page: Page): Locator {
  return findDialog(page).locator('.temp-replace');
}

function replaceConfirmation(page: Page): Locator {
  return replaceNotice(page).locator('mat-checkbox');
}

function kinds(page: Page): Locator {
  return findDialog(page).locator('mat-radio-group');
}

function command(page: Page): Locator {
  return findDialog(page).locator('.temp-command');
}
