import type { Locator, Page } from '@playwright/test';
import { findDialog, findField } from '../support/dialog';
import { SIMULATED_PI } from '../support/simulated-pi';
import type { StackApi } from '../support/stack';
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

const NEW_ZONE_NAME = 'Seed room';
const WALKTHROUGH_RELAY_PREFIX = 'Walkthrough';

interface NodeZone {
  id: string;
  slug: string;
  zoneId: string | null;
  capabilities: { gpio?: { pins: number[] } };
}

interface DevicePin {
  nodeId: string;
  gpio: number;
}

let startingZoneId: string | null = null;

async function findSimulatedPi(stackApi: StackApi): Promise<NodeZone> {
  const nodes = await stackApi.get<NodeZone[]>('/api/nodes');
  const simulatedPi = nodes.find((node) => node.slug === SIMULATED_PI);
  if (!simulatedPi) throw new Error(`${SIMULATED_PI} is not admitted`);
  return simulatedPi;
}

// A role with no relay under rules drives nothing, so the dialog warns only for one that has a relay.
async function addHeaterRelayToSimulatedPi(
  stackApi: StackApi,
  simulatedPi: NodeZone,
): Promise<void> {
  await stackApi.post('/api/devices', {
    nodeId: simulatedPi.slug,
    zoneId: simulatedPi.zoneId,
    name: `${WALKTHROUGH_RELAY_PREFIX} heater`,
    gpio: await findFreePin(stackApi, simulatedPi),
    onLevel: 1,
    onDelayDuration: 0,
    rulesEnabled: true,
    role: 'heater',
  });
}

async function findFreePin(
  stackApi: StackApi,
  simulatedPi: NodeZone,
): Promise<number> {
  const devices = await stackApi.get<DevicePin[]>('/api/devices');
  const takenPins = devices
    .filter((device) => device.nodeId === simulatedPi.slug)
    .map((device) => device.gpio);
  const freePin = (simulatedPi.capabilities.gpio?.pins ?? []).find(
    (pin) => !takenPins.includes(pin),
  );
  if (freePin === undefined) throw new Error(`${SIMULATED_PI} has no free pin`);
  return freePin;
}

// The new zone stays, since nothing deletes a zone; the stack's database is thrown away after the run.
async function moveSimulatedPiBack(stackApi: StackApi): Promise<void> {
  if (startingZoneId === null) return;
  const simulatedPi = await findSimulatedPi(stackApi);
  await stackApi.put(`/api/nodes/${simulatedPi.id}`, {
    zoneId: startingZoneId,
  });
}

function dialogInput(label: string): (page: Page) => Locator {
  return (page) => findField(page, label).locator('input');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

function newZoneButton(page: Page): Locator {
  return page.getByRole('button', { name: 'New zone' });
}

function newZoneCard(page: Page): Locator {
  return page
    .locator('mat-card')
    .filter({ has: page.locator('.zone__name', { hasText: NEW_ZONE_NAME }) });
}

function zoneCard(page: Page): Locator {
  return page.locator('.zone-card');
}

function changeZoneButton(page: Page): Locator {
  return zoneCard(page).getByRole('button', { name: 'Change zone' });
}

function moveNote(page: Page): Locator {
  return findDialog(page).locator('.move-note');
}

function sensorWarning(page: Page): Locator {
  return findDialog(page).locator('.sensor-warning');
}

function sensorLossAcceptance(page: Page): Locator {
  return findDialog(page).locator('mat-checkbox');
}

function relaysNote(page: Page): Locator {
  return findDialog(page).locator('.relays-note');
}

function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}

walkthrough({
  name: 'create-a-zone',
  title: 'Creating a zone and putting a node in it',
  startAt: '/zones',
  prepare: async ({ stackApi }) => {
    const simulatedPi = await findSimulatedPi(stackApi);
    startingZoneId = simulatedPi.zoneId;
    await addHeaterRelayToSimulatedPi(stackApi, simulatedPi);
  },
  cleanUp: async ({ stackApi }) => {
    await moveSimulatedPiBack(stackApi);
    await removeDevicesNamedFrom(stackApi, WALKTHROUGH_RELAY_PREFIX);
  },
  scenes: [
    scene(
      'Create a zone',
      'A zone is made from the zones page, with every rule off.',
      [
        caption('Until now a new zone took SQL. The zones page now makes one.'),
        click(newZoneButton),
        type(dialogInput('Name'), NEW_ZONE_NAME),
        caption('The slug is made from the name, and can be changed.'),
        emphasis(dialogInput('Slug')),
        caption("The timezone starts as the server's own."),
        emphasis(dialogInput('Timezone')),
        click(dialogButton('Create')),
        caption('Every rule starts off, so Seed room drives nothing yet.'),
        emphasis(newZoneCard),
      ],
    ),
    scene(
      'Put a node in it',
      "A node's page says which zone it is in, and moves it.",
      [
        click(linkTo('/nodes'), { navigates: true }),
        click(linkTo(`/nodes/${SIMULATED_PI}`), { navigates: true }),
        caption(`sim-pi's page says which zone its readings count for.`),
        emphasis(zoneCard),
        click(changeZoneButton),
        choose('Zone', NEW_ZONE_NAME),
        caption(
          'Before saving, it says whose rules lose and gain its readings.',
        ),
        emphasis(moveNote),
        caption(
          "sim-pi is Pumphouse's only probe, so its Heater would be left with no sensor.",
        ),
        emphasis(sensorWarning),
        caption('Save waits until a person agrees to that.'),
        click(sensorLossAcceptance),
        caption('Its relays do not move with it.'),
        emphasis(relaysNote),
        click(dialogButton('Save')),
        waitFor(zoneCard, `In ${NEW_ZONE_NAME}`),
        caption('sim-pi is now in Seed room.'),
        emphasis(zoneCard),
      ],
    ),
  ],
});
