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

  it.each([
    ['HUB_OWNER_EMAIL', undefined, 'HUB_OWNER_EMAIL is not set'],
    ['HUB_SESSION_KEY', 'too-short', 'at least 32 bytes'],
    ['OIDC_ISSUER_URL', 'not a url', 'not a URL'],
    ['OIDC_CLIENT_SECRET', '   ', 'OIDC_CLIENT_SECRET is not set'],
  ])('refuses to boot when %s is %s', (name, value, message) => {
    expect(() => readWith({ [name]: value })).toThrow(message);
  });
});
