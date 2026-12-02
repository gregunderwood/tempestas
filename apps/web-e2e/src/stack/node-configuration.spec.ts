import type { Browser, Locator, Page } from '@playwright/test';
import {
  chooseOption,
  findDialog,
  pressInDialog,
  typeInto,
} from '../support/dialog';
import { expect, test, type StackApi } from '../support/stack';
import { removeDevicesNamedFrom } from './test-devices';

// Runs against tools/e2e-stack.sh: the simulated Pi takes its settings from the leader and answers a step later.
const SIMULATED_PI = 'sim-pi';
const DEVICE_NAME_PREFIX = 'E2E configured';
const FAN = `${DEVICE_NAME_PREFIX} fan`;
const FAN_PIN = 17;
const ANSWERED_WITHIN_MILLISECONDS = 20_000;

interface SensorSettings {
  kind: string;
}

interface NodeSummary {
  id: string;
  slug: string;
  capabilities: { gpio?: { pins: number[] } };
  configuration: {
    sensor: SensorSettings;
    lines: { pin: number; failsafe: number | null }[];
  };
}

interface StartingState {
  pins: number[];
  sensor: SensorSettings;
}

// A node claims only what it was last sent, so the spec sends sim-pi its starting pins and sensor back.
let startingState: StartingState = { pins: [], sensor: { kind: 'none' } };

function findConfigurationCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: 'Relay lines' });
}

async function pressInConfigurationCard(
  page: Page,
  label: string,
): Promise<void> {
  await findConfigurationCard(page)
    .locator('button')
    .filter({ hasText: label })
    .click();
}

function removeTestDevices(stackApi: StackApi): Promise<void> {
  return removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX);
}

async function findSimulatedPi(stackApi: StackApi): Promise<NodeSummary> {
  const nodes = await stackApi.get<NodeSummary[]>('/api/nodes');
  const simulatedPi = nodes.find((node) => node.slug === SIMULATED_PI);
  if (!simulatedPi) throw new Error(`${SIMULATED_PI} is not admitted`);
  return simulatedPi;
}

async function rememberStartingState(stackApi: StackApi): Promise<void> {
  const { capabilities, configuration } = await findSimulatedPi(stackApi);
  startingState = {
    pins: capabilities.gpio?.pins ?? [],
    sensor: configuration.sensor,
  };
}

async function addFan(stackApi: StackApi): Promise<void> {
  await stackApi.post('/api/devices', {
    nodeId: SIMULATED_PI,
    name: FAN,
    gpio: FAN_PIN,
    onLevel: 0,
    onDelayDuration: 0,
  });
}

async function sendStartingPinsAndSensorBack(
  stackApi: StackApi,
  browser: Browser,
  baseURL: string | undefined,
): Promise<void> {
  await removeTestDevices(stackApi);
  await addDevicesOnStartingPins(stackApi);
  await restoreStartingSensor(stackApi);
  await sendConfiguration(stackApi);
  await waitForUpToDate(browser, baseURL);
  await removeTestDevices(stackApi);
}

async function addDevicesOnStartingPins(stackApi: StackApi): Promise<void> {
  for (const pin of startingState.pins) {
    await stackApi.post('/api/devices', {
      nodeId: SIMULATED_PI,
      name: `${DEVICE_NAME_PREFIX} restore ${pin}`,
      gpio: pin,
      onLevel: 1,
      isOnWhenCutOff: false,
      onDelayDuration: 0,
    });
  }
}

async function restoreStartingSensor(stackApi: StackApi): Promise<void> {
  const { id } = await findSimulatedPi(stackApi);
  const hadNoSensor = startingState.sensor.kind === 'none';
  await stackApi.put(`/api/nodes/${id}`, {
    sensorSettings: hadNoSensor ? null : startingState.sensor,
  });
}

async function sendConfiguration(stackApi: StackApi): Promise<void> {
  const { id, configuration } = await findSimulatedPi(stackApi);
  await stackApi.post(`/api/nodes/${id}/configuration`, {
    sensor: configuration.sensor,
    lines: configuration.lines.map(({ pin, failsafe }) => ({ pin, failsafe })),
  });
}

async function waitForUpToDate(
  browser: Browser,
  baseURL: string | undefined,
): Promise<void> {
  const page = await browser.newPage({ baseURL });
  try {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await expect(findConfigurationCard(page)).toContainText('up to date', {
      timeout: ANSWERED_WITHIN_MILLISECONDS,
    });
  } finally {
    await page.close();
  }
}

test.describe('Configuring a node from its page', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ stackApi }) => {
    await removeTestDevices(stackApi);
    await rememberStartingState(stackApi);
    await addFan(stackApi);
  });

  test.afterAll(({ stackApi, browser }, { project }) =>
    sendStartingPinsAndSensorBack(stackApi, browser, project.use.baseURL),
  );

  test('will not send until each load has a cut-off choice', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);

    await expect(findConfigurationCard(page)).toContainText(FAN);
    await expect(findConfigurationCard(page)).toContainText(
      'cut-off choice not made',
    );
    await expect(
      findConfigurationCard(page)
        .locator('button')
        .filter({ hasText: 'Send to node' }),
    ).toBeDisabled();
    await expect(findConfigurationCard(page)).toContainText(`${FAN}.`);
  });

  test('takes the cut-off choice from the device form', async ({ page }) => {
    await page.goto('/devices');
    await page
      .locator('mat-card')
      .filter({ hasText: FAN })
      .locator('button')
      .filter({ hasText: 'Edit' })
      .click();

    await chooseOption(page, 'While the node is cut off', 'Off');
    await pressInDialog(page, 'Save');
    await expect(findDialog(page)).toHaveCount(0);

    await page.goto(`/nodes/${SIMULATED_PI}`);
    await expect(findConfigurationCard(page)).toContainText(
      'off while cut off, held high',
    );
  });

  test('sets the sensor, which sends nothing yet', async ({ page }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await pressInConfigurationCard(page, 'Edit sensor');

    await chooseOption(page, 'Sensor', 'Simulated');
    await typeInto(page, 'Sample every', '10');
    await pressInDialog(page, 'Save');

    await expect(findDialog(page)).toHaveCount(0);
    await expect(findConfigurationCard(page)).toContainText(
      'Simulated sensor: every 10 s',
    );
  });

  test('asks first, sends what it showed, and follows the node to up to date', async ({
    page,
  }) => {
    await page.goto(`/nodes/${SIMULATED_PI}`);
    await pressInConfigurationCard(page, 'Send to node');

    await expect(findConfigurationCard(page)).toContainText(
      `Claims BCM ${FAN_PIN} (${FAN}): off while cut off, held high.`,
    );
    await expect(findConfigurationCard(page)).toContainText(
      `${FAN} runs from power-on until the agent claims its pin`,
    );
    await expect(findConfigurationCard(page)).toContainText(
      'restarts the agent',
    );
    await pressInConfigurationCard(page, 'Send');

    await expect(findConfigurationCard(page)).toContainText('up to date', {
      timeout: ANSWERED_WITHIN_MILLISECONDS,
    });
    await expect(findConfigurationCard(page)).toContainText(': accepted');
  });
});
