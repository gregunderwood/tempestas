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
import {
  ACTIVE_HIGH_LABEL,
  SEND_ANSWERED_WITHIN_MILLISECONDS,
  buildAddLoadsScenes,
  type RelayLoad,
} from './claim-the-relay-lines';
import {
  configurationButton,
  configurationStatus,
  confirmation,
  dialogButton,
  dialogInput,
  linkTo,
} from './page-targets';
import { findConfigurationCard } from './simulated-pi';

const HOLD_MINUTES = '10';
const HOLD_TIME_LABEL = `${HOLD_MINUTES} min`;

// The pumphouse board as docs/Pumphouse.md wires it: both loads are on whenever nothing drives them.
export const PUMPHOUSE_BOARD_LOADS: readonly RelayLoad[] = [
  {
    name: 'Heater',
    roleLabel: 'Heater',
    pin: 5,
    onLevelLabel: ACTIVE_HIGH_LABEL,
    cutOff: 'On',
    wiring: 'The heater is on BCM 5; a high pin turns it on.',
    cutOffReason: 'On while cut off: heated, not left to freeze.',
  },
  {
    name: 'Heat tape',
    roleLabel: 'Heat tape',
    pin: 6,
    onLevelLabel: ACTIVE_HIGH_LABEL,
    cutOff: 'On',
    wiring: 'The heat tape is on BCM 6, wired the same.',
    cutOffReason: 'On while cut off: the pipes stay warm too.',
  },
];

export function buildSetTheDeadManScenes(nodeName: string): Scene[] {
  return [
    ...buildAddLoadsScenes(nodeName, PUMPHOUSE_BOARD_LOADS),
    buildChooseHoldTimeScene(nodeName),
    buildSendScene(nodeName),
    buildHistoryScene(),
  ];
}

function buildChooseHoldTimeScene(nodeName: string): Scene {
  return scene(
    `Hold for ${HOLD_MINUTES} minutes`,
    'The node’s page says how long it holds its relays after losing the server, and sets it.',
    [
      click(linkTo('/nodes'), { navigates: true }),
      click(linkTo(`/nodes/${nodeName}`), { navigates: true }),
      caption(
        'Nobody has chosen a time, so 30 seconds without the server switches both loads.',
      ),
      emphasis(holdTime),
      click(configurationButton('Set hold time')),
      type(dialogInput('Minutes'), HOLD_MINUTES),
      click(dialogButton('Save')),
      waitFor(holdTime, `${HOLD_TIME_LABEL} is chosen here but not sent`),
      caption('Chosen, but not sent: the node still holds for 30 seconds.'),
      emphasis(holdTime),
    ],
  );
}

function buildSendScene(nodeName: string): Scene {
  return scene(
    `Send it to ${nodeName}`,
    'The page says what each load will do before anything is sent.',
    [
      click(configurationButton('Send to node')),
      caption(
        'Both loads hold as they are for 10 minutes instead of 30 seconds, and then both go on.',
      ),
      emphasis(confirmation),
      click(configurationButton('Send')),
      waitFor(configurationStatus, 'up to date', {
        timelapse: true,
        timeoutMilliseconds: SEND_ANSWERED_WITHIN_MILLISECONDS,
      }),
      waitFor(holdTime, `as it is for ${HOLD_TIME_LABEL}`),
      caption(
        `${nodeName} restarted into the new settings and reports 10 minutes itself.`,
      ),
      emphasis(holdTime),
    ],
  );
}

function buildHistoryScene(): Scene {
  return scene(
    'Find it in the history',
    'Each send keeps the hold time it carried.',
    [
      caption('The newest send carried 10 minutes, and the node accepted it.'),
      emphasis(sendHistory),
    ],
  );
}

function holdTime(page: Page): Locator {
  return findConfigurationCard(page).locator('.hold-time');
}

function sendHistory(page: Page): Locator {
  return findConfigurationCard(page).locator('.send').first();
}
