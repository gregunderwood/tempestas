import { DeviceRole, type Device } from '@tempestas/domain';
import type { Page } from '@playwright/test';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import { stubApi } from '../support/stub-api';

export const DEVICE_CARDS_NOW = new Date('2026-12-27T07:05:20.000Z');
export const COOLDOWN_LEFT_MILLISECONDS = 192_000;

const NODE_SLUG = 'north-pi';

const DEVICES_BY_PIN: readonly [number, string, DeviceRole][] = [
  [5, 'Heater', DeviceRole.Heater],
  [6, 'Heat tape', DeviceRole.HeatTape],
  [13, 'Exhaust fan', DeviceRole.ExhaustFan],
  [19, 'Grow lights', DeviceRole.Lights],
];

export const DEVICE_COUNT = DEVICES_BY_PIN.length;

interface DeviceCards {
  isHeaterCoolingDown: boolean;
  heaterName?: string;
}

function buildDevice(gpio: number, name: string, role: DeviceRole): Device {
  return {
    id: `device-${gpio}`,
    nodeId: NODE_SLUG,
    zoneId: 'zone-greenhouse',
    name,
    description: null,
    gpio,
    onDelayDuration: 300,
    onAt: null,
    offAt: null,
    onLevel: 1,
    isOnWhenCutOff: null,
    rulesEnabled: true,
    role,
    inputBtuPerHour: null,
    isOn: false,
    canTurnOn: true,
    canTurnOnAt: null,
  };
}

function buildDeviceCards({
  isHeaterCoolingDown,
  heaterName = 'Heater',
}: DeviceCards): Device[] {
  const restartAt = new Date(
    DEVICE_CARDS_NOW.getTime() + COOLDOWN_LEFT_MILLISECONDS,
  ).toISOString();
  return DEVICES_BY_PIN.map(([gpio, name, role]) => {
    const device = buildDevice(gpio, name, role);
    if (role !== DeviceRole.Heater) return device;
    const heater = { ...device, name: heaterName };
    if (!isHeaterCoolingDown) return heater;
    return { ...heater, canTurnOn: false, canTurnOnAt: restartAt };
  });
}

export function findDeviceCards(page: Page) {
  return page.locator('temp-devices-page mat-card');
}

// Set the page's clock first: the countdown reads it from the first render.
export async function openDevicesPage(
  page: Page,
  deviceCards: DeviceCards,
): Promise<void> {
  await stubApi(page);
  // Registered after stubApi, so it answers ahead of the empty device list there.
  await page.route('**/api/devices', (route) =>
    route.fulfill({ json: buildDeviceCards(deviceCards) }),
  );
  await installFakeRealtimeServer(page, []);
  await page.goto('/devices');
}
