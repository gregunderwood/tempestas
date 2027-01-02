import { ConfigService } from '@nestjs/config';
import {
  EnvironmentNameError,
  EnvironmentSetting,
  ReplaySettingError,
  resolveEnvironmentName,
  resolveIsReplay,
} from './environment-setting';

describe('resolveEnvironmentName', () => {
  it('is production when unset, so a real controller configured before environments existed is unchanged', () => {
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

describe('resolveIsReplay', () => {
  it('is off when unset, so every environment simulates or measures unless told otherwise', () => {
    expect(resolveIsReplay(undefined, 'sandbox')).toBe(false);
    expect(resolveIsReplay(' ', 'production')).toBe(false);
    expect(resolveIsReplay('0', 'production')).toBe(false);
  });

  it('replays in a virtual environment when set to 1', () => {
    expect(resolveIsReplay('1', 'sandbox')).toBe(true);
  });

  it('refuses a replay in production, where every reading is real', () => {
    expect(() => resolveIsReplay('1', 'production')).toThrow(
      'TEMPESTAS_REPLAY=1 is set, and environment "production" is real: only a virtual environment replays a recording.',
    );
  });

  it.each(['true', 'yes', '2'])('refuses %s rather than guessing', (value) => {
    expect(() => resolveIsReplay(value, 'sandbox')).toThrow(ReplaySettingError);
  });
});

describe('EnvironmentSetting replay', () => {
  it('reads TEMPESTAS_REPLAY with the environment name', () => {
    const setting = new EnvironmentSetting(
      new ConfigService({
        TEMPESTAS_ENVIRONMENT: 'sandbox',
        TEMPESTAS_REPLAY: '1',
      }),
    );
    expect(setting.isReplay).toBe(true);
  });
});
