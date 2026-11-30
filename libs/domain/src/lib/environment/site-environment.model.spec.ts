import {
  DEFAULT_SITE_ENVIRONMENT,
  SiteEnvironment,
  isSiteEnvironment,
  isTwin,
} from './site-environment.model';

describe('SiteEnvironment', () => {
  it('defaults to production, so a box configured before twins existed is still a real site', () => {
    expect(DEFAULT_SITE_ENVIRONMENT).toBe(SiteEnvironment.Production);
  });

  it('knows only production and twin', () => {
    expect(isSiteEnvironment('production')).toBe(true);
    expect(isSiteEnvironment('twin')).toBe(true);
    expect(isSiteEnvironment('staging')).toBe(false);
    expect(isSiteEnvironment(undefined)).toBe(false);
  });

  it('calls only a twin a twin, and an unknown environment not one', () => {
    expect(isTwin(SiteEnvironment.Twin)).toBe(true);
    expect(isTwin(SiteEnvironment.Production)).toBe(false);
    expect(isTwin(null)).toBe(false);
  });
});
