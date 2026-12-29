import type { Browser, Locator, Page } from '@playwright/test';
import { removeDevicesNamedFrom } from '../stack/test-devices';
import { expect, type StackApi } from './stack';

// The simulated Pi that tools/e2e-stack.sh admits takes its settings from the leader and answers a step later.
export const SIMULATED_PI = 'sim-pi';
export const ANSWERED_WITHIN_MILLISECONDS = 20_000;

interface SensorSettings {
  kind: string;
}

export interface NodeSummary {
  id: string;
  slug: string;
  zoneId: string | null;
  capabilities: { gpio?: { pins: number[] } };
  configuration: {
    sensor: SensorSettings;
    lines: { pin: number; failsafe: number | null }[];
    deadMan: { chosenS: number | null };
  };
}

export interface StartingState {
  pins: number[];
  sensor: SensorSettings;
  chosenDeadManS: number | null;
}

export const EMPTY_STARTING_STATE: StartingState = {
  pins: [],
  sensor: { kind: 'none' },
  chosenDeadManS: null,
};

export interface LoadOnSimulatedPi {
  name: string;
  pin: number;
}

export function findConfigurationCard(page: Page): Locator {
  return page.locator('mat-card').filter({ hasText: 'Relay lines' });
}

export async function findSimulatedPi(
  stackApi: StackApi,
): Promise<NodeSummary> {
  const nodes = await stackApi.get<NodeSummary[]>('/api/nodes');
  const simulatedPi = nodes.find((node) => node.slug === SIMULATED_PI);
  if (!simulatedPi) throw new Error(`${SIMULATED_PI} is not admitted`);
  return simulatedPi;
}

interface DevicePin {
  nodeId: string;
  gpio: number;
}

export async function findFreePinOnSimulatedPi(
  stackApi: StackApi,
): Promise<number> {
  const simulatedPi = await findSimulatedPi(stackApi);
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

export async function readStartingState(
  stackApi: StackApi,
): Promise<StartingState> {
  const { capabilities, configuration } = await findSimulatedPi(stackApi);
  return {
    pins: capabilities.gpio?.pins ?? [],
    sensor: configuration.sensor,
    chosenDeadManS: configuration.deadMan.chosenS,
  };
}

// Held high is off for this load, and it has no cut-off choice yet.
export async function addLoadWithoutCutOffChoice(
  stackApi: StackApi,
  load: LoadOnSimulatedPi,
): Promise<void> {
  await stackApi.post('/api/devices', {
    nodeId: SIMULATED_PI,
    name: load.name,
    gpio: load.pin,
    onLevel: 0,
    onDelayDuration: 0,
  });
}

// A node claims only what it was last sent, so sim-pi is sent its starting pins, sensor and dead-man back.
export async function sendStartingStateBack(
  stackApi: StackApi,
  browser: Browser,
  baseURL: string | undefined,
  startingState: StartingState,
  deviceNamePrefix: string,
): Promise<void> {
  await removeDevicesNamedFrom(stackApi, deviceNamePrefix);
  await addDevicesOnPins(stackApi, startingState.pins, deviceNamePrefix);
  await restoreSettings(stackApi, startingState);
  await sendConfiguration(stackApi);
  await waitForUpToDate(browser, baseURL);
  await removeDevicesNamedFrom(stackApi, deviceNamePrefix);
}

async function addDevicesOnPins(
  stackApi: StackApi,
  pins: number[],
  deviceNamePrefix: string,
): Promise<void> {
  for (const pin of pins) {
    await stackApi.post('/api/devices', {
      nodeId: SIMULATED_PI,
      name: `${deviceNamePrefix} restore ${pin}`,
      gpio: pin,
      onLevel: 1,
      isOnWhenCutOff: false,
      onDelayDuration: 0,
    });
  }
}

async function restoreSettings(
  stackApi: StackApi,
  { sensor, chosenDeadManS }: StartingState,
): Promise<void> {
  const { id } = await findSimulatedPi(stackApi);
  const hadNoSensor = sensor.kind === 'none';
  await stackApi.put(`/api/nodes/${id}`, {
    sensorSettings: hadNoSensor ? null : sensor,
    deadManS: chosenDeadManS,
  });
}

async function sendConfiguration(stackApi: StackApi): Promise<void> {
  const { id, configuration } = await findSimulatedPi(stackApi);
  await stackApi.post(`/api/nodes/${id}/configuration`, {
    sensor: configuration.sensor,
    lines: configuration.lines.map(({ pin, failsafe }) => ({ pin, failsafe })),
    deadManS: configuration.deadMan.chosenS,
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
