import { DeviceRole, type Device } from '@tempestas/domain';
import type { Page } from '@playwright/test';

export const DEVICE_CARDS_NOW = new Date('2026-12-27T07:05:20.000Z');
export const COOLDOWN_LEFT_MILLISECONDS = 192_000;

const NODE_SLUG = 'north-pi';

const DEVICES_BY_PIN: readonly [number, string, DeviceRole][] = [
  [5, 'Heater', DeviceRole.Heater],
  [6, 'Heat tape', DeviceRole.HeatTape],
  [13, 'Exhaust fan', DeviceRole.ExhaustFan],
  [19, 'Grow lights', DeviceRole.Lights],
];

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

function buildDeviceCards(isHeaterCoolingDown: boolean): Device[] {
  const devices = DEVICES_BY_PIN.map(([gpio, name, role]) =>
    buildDevice(gpio, name, role),
  );
  if (!isHeaterCoolingDown) return devices;
  const restartAt = new Date(
    DEVICE_CARDS_NOW.getTime() + COOLDOWN_LEFT_MILLISECONDS,
  ).toISOString();
  return devices.map((device) =>
    device.role === DeviceRole.Heater
      ? { ...device, canTurnOn: false, canTurnOnAt: restartAt }
      : device,
  );
}

// Registered after stubApi, so it answers ahead of the empty device list there.
export async function stubDeviceCards(
  page: Page,
  isHeaterCoolingDown: boolean,
): Promise<void> {
  await page.route('**/api/devices', (route) =>
    route.fulfill({ json: buildDeviceCards(isHeaterCoolingDown) }),
  );
}
