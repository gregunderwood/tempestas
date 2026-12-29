import { DeviceRole } from '@tempestas/domain';
import {
  describeLightsOn,
  findLightsOn,
  type GuardedDevice,
} from './lights-guard';

function buildDevice(overrides: Partial<GuardedDevice>): GuardedDevice {
  return {
    id: 'device-1',
    name: 'Grow lights',
    role: DeviceRole.Lights,
    isOn: true,
    ...overrides,
  };
}

describe('findLightsOn', () => {
  it('finds only lights that are on', () => {
    const lightsOn = buildDevice({ id: 'lights-on' });
    const devices = [
      lightsOn,
      buildDevice({ id: 'lights-off', isOn: false }),
      buildDevice({ id: 'burner', role: DeviceRole.Co2Generator }),
      buildDevice({ id: 'unassigned', role: null }),
    ];

    expect(findLightsOn(devices)).toEqual([lightsOn]);
  });
});

describe('describeLightsOn', () => {
  it('names the light that is on and why the upgrade waits', () => {
    expect(describeLightsOn([buildDevice({})])).toBe(
      'Grow lights is on. Turn it off before upgrading: an HPS lamp that drops out during the restart needs about 15 minutes to restrike.',
    );
  });

  it('names every light that is on', () => {
    expect(
      describeLightsOn([
        buildDevice({ name: 'North lights' }),
        buildDevice({ name: 'South lights' }),
      ]),
    ).toMatch(/^North lights, South lights are on\. Turn them off/);
  });
});
