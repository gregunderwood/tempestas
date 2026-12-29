import {
  type RunningFakeIssuer,
  startFakeOidcIssuer,
} from '../../testing/fake-oidc-issuer';
import { followAuthorization } from '../../testing/follow-authorization';
import type { AuthorizationRequest } from './identity-provider';
import { UntrustedReplyError } from './identity-provider';
import { OidcIdentityProvider } from './oidc-identity-provider';

const CALLBACK_URL = new URL('http://localhost:4300/api/auth/callback');
const CLIENT_ID = 'hub-specs';
const CLIENT_SECRET = 'hub-specs-secret';
const REQUEST: AuthorizationRequest = {
  state: 'state-from-the-hub',
  nonce: 'nonce-from-the-hub',
  codeVerifier: 'a-code-verifier-that-is-at-least-forty-three-characters-long',
};

describe('OidcIdentityProvider against the fake issuer', () => {
  let issuer: RunningFakeIssuer;
  let provider: OidcIdentityProvider;

  beforeAll(async () => {
    issuer = await startFakeOidcIssuer({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUris: [CALLBACK_URL.href],
      accounts: [
        {
          email: 'visitor@example.com',
          name: 'Vera Visitor',
          isEmailVerified: true,
        },
        {
          email: 'unverified@example.com',
          name: 'Uma',
          isEmailVerified: false,
        },
      ],
    });
    provider = buildProvider(CLIENT_SECRET);
  });

  afterAll(() => issuer.stop());

  function buildProvider(clientSecret: string): OidcIdentityProvider {
    return new OidcIdentityProvider({
      issuerUrl: issuer.issuerUrl,
      clientId: CLIENT_ID,
      clientSecret,
      callbackUrl: CALLBACK_URL,
      isInsecureIssuerAllowed: true,
    });
  }

  async function signInAs(email: string): Promise<URL> {
    return followAuthorization(
      await provider.buildAuthorizationUrl(REQUEST),
      email,
    );
  }

  it('asks for the openid scopes with PKCE, state and nonce', async () => {
    const parameters = (await provider.buildAuthorizationUrl(REQUEST))
      .searchParams;
    expect(parameters.get('scope')).toBe('openid email profile');
    expect(parameters.get('code_challenge_method')).toBe('S256');
    expect(parameters.get('code_challenge')).not.toBe(REQUEST.codeVerifier);
    expect(parameters.get('state')).toBe(REQUEST.state);
    expect(parameters.get('nonce')).toBe(REQUEST.nonce);
    expect(parameters.get('redirect_uri')).toBe(CALLBACK_URL.href);
  });

  it('returns the verified identity from a genuine reply', async () => {
    const identity = await provider.completeSignIn(
      await signInAs('visitor@example.com'),
      REQUEST,
    );
    expect(identity).toMatchObject({
      email: 'visitor@example.com',
      isEmailVerified: true,
      displayName: 'Vera Visitor',
    });
    expect(identity.subject).toMatch(/^[0-9a-f]{64}$/);
  });

  it('passes an unverified email through as unverified, for the hub to refuse', async () => {
    const identity = await provider.completeSignIn(
      await signInAs('unverified@example.com'),
      REQUEST,
    );
    expect(identity.isEmailVerified).toBe(false);
  });

  it.each([
    ['the state', { state: 'another-state' }],
    ['the nonce', { nonce: 'another-nonce' }],
    [
      'the PKCE verifier',
      {
        codeVerifier:
          'another-code-verifier-that-is-also-forty-three-chars-long',
      },
    ],
  ])('refuses a reply when %s does not match', async (_check, mismatch) => {
    const callback = await signInAs('visitor@example.com');
    await expect(
      provider.completeSignIn(callback, { ...REQUEST, ...mismatch }),
    ).rejects.toBeInstanceOf(UntrustedReplyError);
  });

  it('refuses a code that was already exchanged', async () => {
    const callback = await signInAs('visitor@example.com');
    await provider.completeSignIn(callback, REQUEST);
    await expect(
      provider.completeSignIn(callback, REQUEST),
    ).rejects.toBeInstanceOf(UntrustedReplyError);
  });

  it("names the provider's own error code when it refuses the exchange", async () => {
    const callback = await signInAs('visitor@example.com');
    await provider.completeSignIn(callback, REQUEST);
    await expect(provider.completeSignIn(callback, REQUEST)).rejects.toThrow(
      /the provider answered 400 invalid_grant/,
    );
  });

  it('refuses when the hub cannot authenticate as the client', async () => {
    const callback = await signInAs('visitor@example.com');
    await expect(
      buildProvider('a-wrong-secret').completeSignIn(callback, REQUEST),
    ).rejects.toBeInstanceOf(UntrustedReplyError);
  });

  it('retries discovery after the issuer was unreachable', async () => {
    const unreachable = new OidcIdentityProvider({
      issuerUrl: new URL('http://127.0.0.1:9'),
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      callbackUrl: CALLBACK_URL,
      isInsecureIssuerAllowed: true,
    });
    await expect(unreachable.buildAuthorizationUrl(REQUEST)).rejects.toThrow();
    await expect(unreachable.buildAuthorizationUrl(REQUEST)).rejects.toThrow();
  });
});
