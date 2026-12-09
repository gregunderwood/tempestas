const TAILSCALE_REPOSITORY_FILE =
  'https://pkgs.tailscale.com/stable/amazon-linux/2023/tailscale.repo';

export const HUB_TAILNET_TAG = 'tag:hub';
export const HUB_TAILNET_HOSTNAME = 'tempestas-hub';

export interface TailnetJoinOptions {
  readonly region: string;
  readonly authKeyParameter: string;
}

// Funnel and Tailscale SSH stay off: the hub only reaches out to a leader, and nothing reaches in.
export function buildJoinTailnetCommands(
  options: TailnetJoinOptions,
): string[] {
  const readAuthKey = `aws ssm get-parameter --region ${options.region} --name ${options.authKeyParameter} --with-decryption --query Parameter.Value --output text`;
  return [
    `curl -fsSL -o /etc/yum.repos.d/tailscale.repo ${TAILSCALE_REPOSITORY_FILE}`,
    'dnf install -y tailscale',
    'systemctl enable --now tailscaled',
    // The host keeps the VPC's resolver, which SSM, ECR and Let's Encrypt depend on.
    `tailscale up --auth-key="$(${readAuthKey})" --hostname=${HUB_TAILNET_HOSTNAME} --advertise-tags=${HUB_TAILNET_TAG} --accept-dns=false`,
  ];
}
