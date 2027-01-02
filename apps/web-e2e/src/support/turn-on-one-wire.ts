import type { Locator, Page } from '@playwright/test';
import {
  caption,
  choose,
  click,
  emphasis,
  scene,
  type,
  waitFor,
  type Scene,
  type Step,
} from 'ptah/walkthrough';
import { findDialog } from './dialog';
import {
  REBOOT_DONE_WORDS,
  findBoardCard,
  findConfigurationCard,
} from './simulated-pi';

export interface OneWireMachine {
  name: string;
  oneWirePin: number;
  /** In the order the machine lists its probes, which is by their ids. */
  probeNames: readonly string[];
}

const SEND_ANSWERED_WITHIN_MILLISECONDS = 60_000;
// A Pi Zero W takes a minute and a half to come back, and longer after an unclean stop.
const REBOOTED_WITHIN_MILLISECONDS = 5 * 60_000;
const PROBES_FOUND_WITHIN_MILLISECONDS = 60_000;

export function buildTurnOnOneWireScenes(machine: OneWireMachine): Scene[] {
  return [
    buildSeeBoardScene(machine),
    buildChoosePinScene(machine),
    buildSendScene(machine),
    buildRebootScene(machine),
    buildNameProbesScene(machine),
    buildReadingsScene(machine),
  ];
}

function buildSeeBoardScene({ name }: OneWireMachine): Scene {
  return scene(
    `See what ${name} has on`,
    'A new Pi has 1-wire off, so its probes stay silent.',
    [
      caption(
        `${name} says what its board is, what it has on, and what holds each relay while it boots.`,
      ),
      emphasis(findBoardCard),
    ],
  );
}

function buildChoosePinScene({ oneWirePin }: OneWireMachine): Scene {
  return scene(
    'Choose the 1-wire pin',
    'DS18B20 probes share one data wire, and the Pi has to be told which pin it is on.',
    [
      click(boardButton('Edit board')),
      caption(
        'A pin a relay is wired to cannot be chosen, so a bus and a load never share one.',
      ),
      choose('1-wire', `On BCM ${oneWirePin}`),
      click(dialogButton('Save')),
      caption('Saved here, but not sent: nothing on the Pi has changed yet.'),
      emphasis(boardBuses),
    ],
  );
}

function buildSendScene({ name }: OneWireMachine): Scene {
  return scene(
    'See it, then send it',
    'The Pi writes its own boot settings, so nobody edits a file on it.',
    [
      click(configurationButton('Send to agent')),
      caption(
        'Every change to the boot settings is listed first, with each relay’s cut-off level.',
      ),
      emphasis(configurationConfirmation),
      ...sendAndWait(name),
      waitFor(findBoardCard, 'Reboot needed'),
      caption('The settings are written, and come into force at a reboot.'),
      emphasis(boardLevels),
    ],
  );
}

function buildRebootScene({ name }: OneWireMachine): Scene {
  return scene(
    `Reboot ${name} from its page`,
    'Nothing supervises the relays while a Pi boots, so the page says what each will do.',
    [
      click(boardButton('Reboot')),
      caption('It names each load whose boot level is not in place yet.'),
      emphasis(rebootConfirmation),
      click(boardButton('Reboot now')),
      waitFor(findBoardCard, REBOOT_DONE_WORDS, {
        timelapse: true,
        timeoutMilliseconds: REBOOTED_WITHIN_MILLISECONDS,
      }),
      caption(
        'It is back, and from now on the Pi itself holds each relay from about a second after power-on.',
      ),
      emphasis(boardLevels),
    ],
  );
}

function buildNameProbesScene(machine: OneWireMachine): Scene {
  return scene(
    'Name the probes it found',
    'Each probe has an id of its own, which the Pi reads off the wire.',
    [
      waitFor(boardProbes, 'Not named yet', {
        timeoutMilliseconds: PROBES_FOUND_WITHIN_MILLISECONDS,
      }),
      caption(
        'The page lists the probes it found, with what each reads now. No id has to be typed.',
      ),
      emphasis(boardProbes),
      click(configurationButton('Edit sensor')),
      choose('Sensor', 'DS18B20 temperature probes'),
      caption('Warm one in your hand, and its number shows which it is.'),
      ...machine.probeNames.map((probeName, position) =>
        type(probeNameField(position), probeName),
      ),
      click(dialogButton('Save')),
    ],
  );
}

function buildReadingsScene({ name, probeNames }: OneWireMachine): Scene {
  return scene(
    'Send the names, and read them',
    'The names go to the agent like any other setting.',
    [
      click(configurationButton('Send to agent')),
      ...sendAndWait(name),
      ...probeNames.map((probeName) => waitFor(boardProbes, probeName)),
      caption('Every probe now has a name, and is read under it.'),
      emphasis(boardProbes),
      caption(
        'Next, put them in one glass of water and calibrate them together on the Sensors page.',
      ),
      click(linkTo('/sensors'), { navigates: true }),
      emphasis(sensorsCard),
    ],
  );
}

function sendAndWait(name: string): Step[] {
  return [
    click(configurationButton('Send')),
    waitFor(configurationStatus, 'up to date', {
      timelapse: true,
      timeoutMilliseconds: SEND_ANSWERED_WITHIN_MILLISECONDS,
    }),
    caption(`${name} runs the new settings.`),
    emphasis(configurationStatus),
  ];
}

function matchExactly(label: string): RegExp {
  return new RegExp(`^\\s*${label}\\s*$`);
}

function boardButton(label: string): (page: Page) => Locator {
  return (page) =>
    findBoardCard(page)
      .locator('button')
      .filter({ hasText: matchExactly(label) });
}

function boardSection(heading: string): (page: Page) => Locator {
  return (page) =>
    findBoardCard(page).locator('section.part').filter({ hasText: heading });
}

const boardBuses = boardSection('Buses');
const boardLevels = boardSection('Boot levels');
const boardProbes = boardSection('Probes');

function rebootConfirmation(page: Page): Locator {
  return findBoardCard(page).locator('.confirm');
}

function configurationButton(label: string): (page: Page) => Locator {
  return (page) =>
    findConfigurationCard(page)
      .locator('button')
      .filter({ hasText: matchExactly(label) });
}

function configurationConfirmation(page: Page): Locator {
  return findConfigurationCard(page).locator('.confirm');
}

function configurationStatus(page: Page): Locator {
  return findConfigurationCard(page).locator('mat-card-subtitle');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

function probeNameField(position: number): (page: Page) => Locator {
  return (page) => findDialog(page).locator('input.probe-name').nth(position);
}

function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}

function sensorsCard(page: Page): Locator {
  return page.locator('mat-card').filter({
    has: page.locator('mat-card-title', { hasText: 'Sensors' }),
  });
}
