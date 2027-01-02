import type { Device } from '@tempestas/domain';
import type { GuardedDevice } from '@tempestas/system-upgrade';

const DEVICES_PATH = '/api/devices';
const READ_TIMEOUT_MILLISECONDS = 3_000;

/** The devices of the controller on this same machine; throws when it does not answer with them. */
export async function readLocalDevices(
  controllerUrl: string,
): Promise<GuardedDevice[]> {
  const response = await fetch(new URL(DEVICES_PATH, controllerUrl), {
    signal: AbortSignal.timeout(READ_TIMEOUT_MILLISECONDS),
  });
  const devices: unknown = await response.json();
  if (!response.ok || !isDeviceList(devices)) {
    throw new Error(`${DEVICES_PATH} answered ${response.status}`);
  }
  return devices;
}

function isDeviceList(value: unknown): value is Device[] {
  return (
    Array.isArray(value) &&
    value.every(
      (device: Partial<Device> | null) => typeof device?.isOn === 'boolean',
    )
  );
}
