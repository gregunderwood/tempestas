import { HubConfigError, readHubConfig } from './hub-config';

const VALID_SETTINGS: Record<string, string> = {
  HUB_PUBLIC_ORIGIN: 'https://tempestas.app/',
  HUB_OWNER_EMAIL: '  Owner@Example.com ',
  HUB_SESSION_KEY: 'k'.repeat(32),
  OIDC_ISSUER_URL: 'https://accounts.google.com',
  OIDC_CLIENT_ID: 'client',
  OIDC_CLIENT_SECRET: 'secret',
};

function readWith(overrides: Record<string, string | undefined>) {
  const settings = { ...VALID_SETTINGS, ...overrides };
  return readHubConfig((name) => settings[name]);
}

describe('readHubConfig', () => {
  it('builds the callback from the public origin and normalizes the owner email', () => {
    const config = readWith({});
    expect(config.callbackUrl.href).toBe(
      'https://tempestas.app/api/auth/callback',
    );
    expect(config.ownerEmail).toBe('owner@example.com');
    expect(config.port).toBe(7100);
    expect(config.isInsecureIssuerAllowed).toBe(false);
  });

  it('allows plain HTTP only for an issuer and origin on this machine', () => {
    const config = readWith({
      HUB_PUBLIC_ORIGIN: 'http://localhost:4300',
      OIDC_ISSUER_URL: 'http://127.0.0.1:7199',
    });
    expect(config.isInsecureIssuerAllowed).toBe(true);
    expect(() =>
      readWith({ HUB_PUBLIC_ORIGIN: 'http://tempestas.app' }),
    ).toThrow(HubConfigError);
  });

  it('serves sites under the public origin and reaches leaders on port 7000 unless told otherwise', () => {
    const config = readWith({});
    expect(config.siteOrigin.href).toBe('https://tempestas.app/');
    expect(config.leaderPort).toBe(7000);
    const local = readWith({
      HUB_SITE_ORIGIN: 'http://localhost:7100/ignored',
      HUB_LEADER_PORT: '7300',
    });
    expect(local.siteOrigin.href).toBe('http://localhost:7100/');
    expect(local.leaderPort).toBe(7300);
  });

  it("reads every site's health every three minutes, giving each read five seconds, unless told otherwise", () => {
    const config = readWith({});
    expect(config.siteHealthIntervalMs).toBe(180_000);
    expect(config.siteHealthTimeoutMs).toBe(5_000);
    const shortened = readWith({
      HUB_SITE_HEALTH_INTERVAL_SECONDS: '2',
      HUB_SITE_HEALTH_TIMEOUT_SECONDS: '0.5',
    });
    expect(shortened.siteHealthIntervalMs).toBe(2_000);
    expect(shortened.siteHealthTimeoutMs).toBe(500);
  });

  it('trusts only a proxy on this machine to name the visitor unless told otherwise', () => {
    expect(readWith({}).trustedProxies).toBe('loopback');
    expect(
      readWith({ HUB_TRUSTED_PROXIES: ' loopback, uniquelocal ' })
        .trustedProxies,
    ).toBe('loopback, uniquelocal');
  });

  it.each([
    ['HUB_SITE_ORIGIN', 'http://sites.example', 'must be https'],
    ['HUB_LEADER_PORT', '70000', 'not a port'],
    ['HUB_LEADER_PORT', 'seven', 'not a port'],
    ['HUB_SITE_HEALTH_INTERVAL_SECONDS', '0', 'not a positive number'],
    ['HUB_SITE_HEALTH_TIMEOUT_SECONDS', 'soon', 'not a positive number'],
    ['HUB_OWNER_EMAIL', undefined, 'HUB_OWNER_EMAIL is not set'],
    ['HUB_SESSION_KEY', 'too-short', 'at least 32 bytes'],
    ['OIDC_ISSUER_URL', 'not a url', 'not a URL'],
    ['OIDC_CLIENT_SECRET', '   ', 'OIDC_CLIENT_SECRET is not set'],
  ])('refuses to boot when %s is %s', (name, value, message) => {
    expect(() => readWith({ [name]: value })).toThrow(message);
  });
});
