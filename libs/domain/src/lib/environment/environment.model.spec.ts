import {
  PRODUCTION_ENVIRONMENT,
  isEnvironmentName,
  isVirtualEnvironment,
} from './environment.model';

describe('environment names', () => {
  it('reserves production for the real site', () => {
    expect(PRODUCTION_ENVIRONMENT).toBe('production');
  });

  it.each(['production', 'staging', 'layout-trial', 'pr-214', 'a'.repeat(32)])(
    'accepts %s',
    (name) => {
      expect(isEnvironmentName(name)).toBe(true);
    },
  );

  it.each([
    ['empty', ''],
    ['capitalised', 'Production'],
    ['starting with a digit', '214-pr'],
    ['starting with a hyphen', '-staging'],
    ['spaced', 'layout trial'],
    ['underscored', 'layout_trial'],
    ['longer than 32 characters', 'a'.repeat(33)],
    ['not a string', 214],
  ])('refuses a name that is %s', (_description, name) => {
    expect(isEnvironmentName(name)).toBe(false);
  });

  it('calls every name but production virtual, and an unknown one neither', () => {
    expect(isVirtualEnvironment('production')).toBe(false);
    expect(isVirtualEnvironment('staging')).toBe(true);
    expect(isVirtualEnvironment('prod')).toBe(true);
    expect(isVirtualEnvironment(null)).toBe(false);
  });
});
