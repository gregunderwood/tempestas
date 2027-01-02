import type { Locator, Page } from '@playwright/test';
import type { WaitingMachine } from '@tempestas/domain';
import {
  caption,
  click,
  emphasis,
  scene,
  type,
  waitFor,
  type Scene,
} from 'ptah/walkthrough';
import { findDialog, findHardwareChoice } from './dialog';
import { dialogButton, dialogInput } from './page-targets';
import type { StackApi } from './stack';

export async function cancelWaitingMachines(stackApi: StackApi): Promise<void> {
  for (const machine of await stackApi.get<WaitingMachine[]>('/api/machines')) {
    await stackApi.delete(`/api/machines/${machine.id}`);
  }
}

export function buildAddHardwareScenes(machineName: string): Scene[] {
  return [
    buildChooseAnAgentScene(),
    buildNameTheMachineScene(machineName),
    buildGetTheCommandScene(machineName),
  ];
}

function buildChooseAnAgentScene(): Scene {
  return scene(
    'Choose what to add',
    'Add hardware is on the leader’s Hardware page. It asks first whether this is a controller or an agent.',
    [
      click(addHardwareButton),
      caption(
        'A controller runs tempestas itself. An agent only holds relays and sensors, so that is the one to choose here.',
      ),
      emphasis(hardwareChoices),
      click(agentChoice),
    ],
  );
}

function buildNameTheMachineScene(machineName: string): Scene {
  return scene(
    'Name the agent',
    'An agent has a name, and is a Linux computer or a Pico.',
    [
      type(dialogInput('Name'), machineName),
      caption(
        'Each kind that cannot be added yet says why, so no command is ever made that would not work.',
      ),
      emphasis(kinds),
    ],
  );
}

function buildGetTheCommandScene(machineName: string): Scene {
  return scene(
    'Get its command',
    'One command, with a code that works once and for a short time.',
    [
      click(dialogButton('Make its command')),
      waitFor(command, 'join'),
      caption(
        `This is what gets pasted on ${machineName}. Its code works once, and stops working at the time shown.`,
      ),
      emphasis(command),
    ],
  );
}

/** The walkthrough's ending: the code on screen no longer works, and the page no longer lists the machine. */
export function buildCancelTheMachineScene(machineName: string): Scene {
  return scene(
    'Cancel it',
    'Until the agent joins, cancelling it takes its code out of use at once.',
    [
      click(dialogButton('Cancel this machine')),
      caption(
        `The code that was on screen no longer works, and ${machineName} left the list with no broker login made.`,
      ),
      emphasis(addHardwarePanel),
    ],
  );
}

export function buildReplaceAMachineScenes(nodeName: string): Scene[] {
  return [
    buildNameTheReplacedNodeScene(nodeName),
    buildConfirmReplacingScene(nodeName),
    buildKeepTheOldMachineScene(nodeName),
  ];
}

function buildNameTheReplacedNodeScene(nodeName: string): Scene {
  return scene(
    'Use the name it had',
    `${nodeName}’s card was reflashed, so it is blank. Add it under the same name.`,
    [
      click(addHardwareButton),
      click(agentChoice),
      type(dialogInput('Name'), nodeName),
      caption(
        'An agent already has this name, so the page says what would be cut off, what is kept, and that the new machine holds no relay lines yet.',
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
        `The command is made. Nothing has happened to ${nodeName} yet: the old one is cut off only when this code is used.`,
      ),
      emphasis(command),
    ],
  );
}

function buildKeepTheOldMachineScene(nodeName: string): Scene {
  return scene(
    'Change your mind',
    'Until the code is used, cancelling leaves everything as it was.',
    [
      click(dialogButton('Cancel this machine')),
      caption(
        `The code no longer works, and ${nodeName} is still the agent it was, connected throughout.`,
      ),
      emphasis(nodeCard(nodeName)),
    ],
  );
}

function nodeCard(nodeName: string): (page: Page) => Locator {
  return (page) => page.locator('mat-card').filter({ hasText: nodeName });
}

function addHardwarePanel(page: Page): Locator {
  return page.locator('temp-add-hardware-panel');
}

function addHardwareButton(page: Page): Locator {
  return addHardwarePanel(page)
    .locator('button')
    .filter({ hasText: 'Add hardware' });
}

function replaceNotice(page: Page): Locator {
  return findDialog(page).locator('.temp-replace');
}

function replaceConfirmation(page: Page): Locator {
  return replaceNotice(page).locator('mat-checkbox');
}

function hardwareChoices(page: Page): Locator {
  return findDialog(page).locator('.temp-choices');
}

function agentChoice(page: Page): Locator {
  return findHardwareChoice(page, 'Agent');
}

function kinds(page: Page): Locator {
  return findDialog(page).locator('mat-radio-group');
}

function command(page: Page): Locator {
  return findDialog(page).locator('.temp-command');
}
