import { Aspects, type App, type IAspect } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as route53 from 'aws-cdk-lib/aws-route53';
import type { IConstruct } from 'constructs';
import { createNuwaStacks, type NuwaStacks } from 'nuwa';
import { HUB_CONFIG, TAILSCALE_OAUTH_SECRET_PARAMETER } from './hub-config';
import { buildJoinTailnetCommands } from './tailnet';

// One hop reaches the host itself; a container behind Docker's bridge is a second hop and is refused.
const HOST_ONLY_METADATA_HOP_LIMIT = 1;

export function createHubStacks(app: App): NuwaStacks {
  const stacks = createNuwaStacks(app, HUB_CONFIG, {
    additionalUserDataCommands: buildJoinTailnetCommands({
      region: HUB_CONFIG.region,
      oauthSecretParameter: TAILSCALE_OAUTH_SECRET_PARAMETER,
    }),
  });
  Aspects.of(stacks.host).add(new KeepInstanceRoleFromContainers());
  addSiteSubdomains(stacks);
  return stacks;
}

// Every site is a subdomain served by this host; Caddy gets each one's certificate on demand, once the hub knows the site.
function addSiteSubdomains(stacks: NuwaStacks): void {
  new route53.ARecord(stacks.foundation, 'SiteSubdomains', {
    zone: stacks.foundation.zone,
    recordName: '*',
    target: route53.RecordTarget.fromIpAddresses(
      stacks.foundation.elasticIp.attrPublicIp,
    ),
  });
}

// A container that could read the instance role could read every secret the host may, the tailnet key included.
// An aspect, because the launch template it changes is itself made by CDK's IMDSv2 aspect during synth.
class KeepInstanceRoleFromContainers implements IAspect {
  visit(node: IConstruct): void {
    if (!(node instanceof ec2.CfnLaunchTemplate)) return;
    node.addPropertyOverride(
      'LaunchTemplateData.MetadataOptions.HttpPutResponseHopLimit',
      HOST_ONLY_METADATA_HOP_LIMIT,
    );
  }
}
