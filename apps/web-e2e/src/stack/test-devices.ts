import type { StackApi } from '../support/stack';

interface DeviceSummary {
  id: string;
  name: string;
}

export async function removeDevicesNamedFrom(
  stackApi: StackApi,
  prefix: string,
): Promise<void> {
  const devices = await stackApi.get<DeviceSummary[]>('/api/devices');
  const testDevices = devices.filter((device) =>
    device.name.startsWith(prefix),
  );
  for (const device of testDevices) {
    await stackApi.postIgnoringStatus(`/api/devices/${device.id}/off`);
    await stackApi.delete(`/api/devices/${device.id}`);
  }
}
