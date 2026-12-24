import { DeviceRole, type Device } from '@tempestas/domain';

export type GuardedDevice = Pick<Device, 'id' | 'name' | 'role' | 'isOn'>;

/** The lights that are on now, which an upgrade's restart could drop out. */
export function findLightsOn<Candidate extends GuardedDevice>(
  devices: readonly Candidate[],
): Candidate[] {
  return devices.filter(
    (device) => device.role === DeviceRole.Lights && device.isOn,
  );
}

/** Why the upgrade waits, naming each light that is on. */
export function describeLightsOn(lights: readonly GuardedDevice[]): string {
  const names = lights.map((light) => light.name).join(', ');
  const isOne = lights.length === 1;
  return (
    `${names} ${isOne ? 'is' : 'are'} on. Turn ${isOne ? 'it' : 'them'} off before upgrading: ` +
    'an HPS lamp that drops out during the restart needs about 15 minutes to restrike.'
  );
}
