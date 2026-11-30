import { ConfigService } from '@nestjs/config';
import {
  EnvironmentNameError,
  EnvironmentSetting,
  resolveEnvironmentName,
} from './environment-setting';

describe('resolveEnvironmentName', () => {
  it('is production when unset, so a real box configured before environments existed is unchanged', () => {
    expect(resolveEnvironmentName(undefined)).toBe('production');
    expect(resolveEnvironmentName('  ')).toBe('production');
  });

  it('takes any valid name as written', () => {
    expect(resolveEnvironmentName('staging ')).toBe('staging');
    expect(resolveEnvironmentName('pr-214')).toBe('pr-214');
  });

  // A name read as production, or as another name, would skip the check that keeps it off the real broker.
  it.each(['Production', 'layout trial', '214', 'a'.repeat(33)])(
    'refuses %s rather than guessing',
    (configuredName) => {
      expect(() => resolveEnvironmentName(configuredName)).toThrow(
        EnvironmentNameError,
      );
    },
  );

  it('says what a name may be', () => {
    expect(() => resolveEnvironmentName('Staging')).toThrow(
      'TEMPESTAS_ENVIRONMENT="Staging" is not an environment name: use lowercase letters, digits and hyphens, starting with a letter, at most 32 characters.',
    );
  });
});

describe('EnvironmentSetting', () => {
  it('reads TEMPESTAS_ENVIRONMENT once, at construction', () => {
    const setting = new EnvironmentSetting(
      new ConfigService({ TEMPESTAS_ENVIRONMENT: 'layout-trial' }),
    );
    expect(setting.name).toBe('layout-trial');
    expect(setting.isVirtual).toBe(true);
  });

  // A real server misnamed `prod` is virtual, so it refuses production's broker rather than drive it.
  it('calls only production real', () => {
    expect(new EnvironmentSetting(new ConfigService({})).isVirtual).toBe(false);
    expect(
      new EnvironmentSetting(
        new ConfigService({ TEMPESTAS_ENVIRONMENT: 'prod' }),
      ).isVirtual,
    ).toBe(true);
  });
});
