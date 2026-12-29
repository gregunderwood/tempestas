import { type FakeAccount, startFakeOidcIssuer } from './fake-oidc-issuer';

const DEFAULT_PORT = 7199;
const DEVELOPMENT_ACCOUNTS: FakeAccount[] = [
  { email: 'owner@example.com', name: 'Owen Owner', isEmailVerified: true },
  { email: 'visitor@example.com', name: 'Vera Visitor', isEmailVerified: true },
  {
    email: 'newcomer@example.com',
    name: 'Nia Newcomer',
    isEmailVerified: true,
  },
  {
    email: 'stranger@example.com',
    name: 'Sam Stranger',
    isEmailVerified: true,
  },
  {
    email: 'unverified@example.com',
    name: 'Uma Unverified',
    isEmailVerified: false,
  },
];
const DEVELOPMENT_REDIRECT_URIS = [
  'http://localhost:4300/api/auth/callback',
  'http://localhost:7100/api/auth/callback',
];

async function runFakeIssuer(): Promise<void> {
  const issuer = await startFakeOidcIssuer({
    clientId: process.env['OIDC_CLIENT_ID'] ?? 'hub-development',
    clientSecret: process.env['OIDC_CLIENT_SECRET'] ?? 'fake-issuer-secret',
    redirectUris: readRedirectUris(),
    accounts: DEVELOPMENT_ACCOUNTS,
    port: Number(process.env['FAKE_OIDC_PORT'] ?? DEFAULT_PORT),
  });
  console.log(`Fake OIDC issuer listening at ${issuer.issuerUrl.href}`);
}

function readRedirectUris(): string[] {
  const configured = process.env['FAKE_OIDC_REDIRECT_URIS'];
  return configured ? configured.split(',') : DEVELOPMENT_REDIRECT_URIS;
}

void runFakeIssuer();
