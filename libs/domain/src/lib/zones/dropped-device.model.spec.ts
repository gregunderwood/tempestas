import { DeviceRole } from '../devices/device.model';
import { findDroppedRoles, planDroppedDevice } from './dropped-device.model';
import type { RuleTemplate } from './rule-template.model';

const DRIVES_THE_BURNER = {
  rulesConfig: { enabledRoles: [DeviceRole.Co2Generator] },
} as RuleTemplate;

describe('findDroppedRoles', () => {
  it('finds each role the zone drives now that the template does not', () => {
    expect(
      findDroppedRoles(
        {
          enabledRoles: [
            DeviceRole.Heater,
            DeviceRole.Co2Generator,
            DeviceRole.Lights,
          ],
        },
        DRIVES_THE_BURNER,
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.Lights]);
  });

  it.each([
    ['drives nothing', { enabledRoles: [] }],
    ['has no roles listed', {}],
    ['has roles that are not a list', { enabledRoles: 'heater' }],
    ['has roles nobody knows', { enabledRoles: ['furnace', 7] }],
    ['is not an object', 'garbage'],
    ['is missing', null],
    ['was never set', undefined],
  ])('finds none in a stored config that %s', (_description, rulesConfig) => {
    expect(findDroppedRoles(rulesConfig, DRIVES_THE_BURNER)).toEqual([]);
  });
});

describe('planDroppedDevice', () => {
  it.each([DeviceRole.Heater, DeviceRole.HeatTape])(
    'ends a %s on, so nothing freezes',
    (role) => expect(planDroppedDevice(role, true)).toBe('end-on'),
  );

  it.each([DeviceRole.Co2Generator, DeviceRole.Lights, DeviceRole.ExhaustFan])(
    'switches a %s off',
    (role) => expect(planDroppedDevice(role, true)).toBe('switch-off'),
  );

  it.each(Object.values(DeviceRole))(
    'leaves a %s a person holds as it is',
    (role) => expect(planDroppedDevice(role, false)).toBe('leave-held'),
  );
});
