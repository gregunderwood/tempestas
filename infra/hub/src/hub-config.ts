import { GitHubOidcProvider, type NuwaAppConfig } from 'nuwa';

// Identifiers, not credentials: nothing here is secret.
const WAYFINDER_ACCOUNT = '742188596859';
const REGION = 'ca-central-1';

export const HUB_APP_NAME = 'tempestas-hub';
export const SECRET_PARAMETER_PATH = `/${HUB_APP_NAME}/production`;
export const TAILSCALE_OAUTH_SECRET_PARAMETER = `${SECRET_PARAMETER_PATH}/tailscale-oauth-client-secret`;

// The parameters deploy/hub/nuwa.env writes into the host's .env; the spec keeps the two lists in step.
const APP_SECRET_NAMES = [
  'database-password',
  'session-key',
  'owner-email',
  'oidc-client-id',
  'oidc-client-secret',
];

export const HUB_CONFIG: NuwaAppConfig = {
  appName: HUB_APP_NAME,
  domain: 'tempestas.app',
  account: WAYFINDER_ACCOUNT,
  region: REGION,
  availabilityZone: `${REGION}a`,
  instanceType: 't4g.small',
  services: [{ name: 'hub' }, { name: 'caddy' }],
  github: {
    subject: 'repo:gregunderwood@313113/tempestas@1362159060',
    environment: 'hub-production',
    oidcProvider: {
      existingProviderArn: GitHubOidcProvider.arnInAccount(WAYFINDER_ACCOUNT),
    },
  },
  secretParameters: [
    ...APP_SECRET_NAMES.map((name) => `${SECRET_PARAMETER_PATH}/${name}`),
    TAILSCALE_OAUTH_SECRET_PARAMETER,
  ],
  // The budget counts the whole account, so this covers wayfinder's spend as well as the hub's.
  monthlyBudgetUsd: 60,
  compose: {
    version: 'v5.6.1',
    sha256: '42cfa75f51ad0ccf290bad37899e0038a8c10a0069e85233ecc1d53e3ff1347d',
  },
  dataFilesystemLabel: 'hub-data',
  domainRegistrar: 'Namecheap',
  uptimeCheckPath: '/api/health',
  // Apart from wayfinder's 10.40.0.0/24, so the two could ever be peered.
  vpcCidr: '10.41.0.0/24',
  hasWwwRecord: false,
};
