const TAILSCALE_REPOSITORY_FILE =
  'https://pkgs.tailscale.com/stable/amazon-linux/2023/tailscale.repo';
// Under /run, which is memory only, and removed when the boot script exits.
const AUTH_KEY_FILE = '/run/tailscale-auth-key';
// An OAuth client secret joins as an auth key with these; the node is tagged and needs no approval.
const OAUTH_SECRET_AS_AUTH_KEY = '?ephemeral=false&preauthorized=true';
const JOIN_TIMEOUT = '2m';

export const HUB_TAILNET_TAG = 'tag:hub';
export const HUB_TAILNET_HOSTNAME = 'tempestas-hub';

export interface TailnetJoinOptions {
  readonly region: string;
  readonly oauthSecretParameter: string;
}

// Funnel and Tailscale SSH stay off: the hub only reaches out to a leader, and nothing reaches in.
export function buildJoinTailnetCommands(
  options: TailnetJoinOptions,
): string[] {
  return [
    `curl -fsSL -o /etc/yum.repos.d/tailscale.repo ${TAILSCALE_REPOSITORY_FILE}`,
    'dnf install -y tailscale',
    'systemctl enable --now tailscaled',
    // Set before the read, so the secret goes however the boot ends, a failed join included.
    `trap 'rm -f ${AUTH_KEY_FILE}' EXIT`,
    ...writeAuthKeyFile(options),
    // The host keeps the VPC's resolver, which SSM, ECR and Let's Encrypt depend on.
    `tailscale up --auth-key=file:${AUTH_KEY_FILE} --hostname=${HUB_TAILNET_HOSTNAME} --advertise-tags=${HUB_TAILNET_TAG} --accept-dns=false --timeout=${JOIN_TIMEOUT}`,
  ];
}

// Its own command, so a failed read stops the boot instead of leaving tailscale up waiting for a login.
function writeAuthKeyFile(options: TailnetJoinOptions): string[] {
  return [
    `(umask 077 && aws ssm get-parameter --region ${options.region} --name ${options.oauthSecretParameter} --with-decryption --query Parameter.Value --output text | tr -d '\\n' > ${AUTH_KEY_FILE})`,
    `[ -s ${AUTH_KEY_FILE} ]`,
    `printf '%s' '${OAUTH_SECRET_AS_AUTH_KEY}' >> ${AUTH_KEY_FILE}`,
  ];
}
