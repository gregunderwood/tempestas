import { ConfigService } from '@nestjs/config';
import { SiteEnvironment } from '@tempestas/domain';
import {
  SiteEnvironmentError,
  SiteEnvironmentSetting,
  resolveSiteEnvironment,
} from './site-environment';

describe('resolveSiteEnvironment', () => {
  it('is production when unset, so a real box configured before twins existed is unchanged', () => {
    expect(resolveSiteEnvironment(undefined)).toBe(SiteEnvironment.Production);
    expect(resolveSiteEnvironment('  ')).toBe(SiteEnvironment.Production);
  });

  it('reads twin and production whatever their case', () => {
    expect(resolveSiteEnvironment('Twin ')).toBe(SiteEnvironment.Twin);
    expect(resolveSiteEnvironment('PRODUCTION')).toBe(
      SiteEnvironment.Production,
    );
  });

  // A misspelt twin read as production would skip the check that keeps it off the real broker.
  it('refuses anything else rather than guessing', () => {
    expect(() => resolveSiteEnvironment('twinn')).toThrow(SiteEnvironmentError);
    expect(() => resolveSiteEnvironment('sandbox')).toThrow(
      'TEMPESTAS_ENVIRONMENT="sandbox" is not an environment; use "production" or "twin".',
    );
  });
});

describe('SiteEnvironmentSetting', () => {
  it('reads TEMPESTAS_ENVIRONMENT once, at construction', () => {
    const setting = new SiteEnvironmentSetting(
      new ConfigService({ TEMPESTAS_ENVIRONMENT: 'twin' }),
    );
    expect(setting.environment).toBe(SiteEnvironment.Twin);
  });
});
