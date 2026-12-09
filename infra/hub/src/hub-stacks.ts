import type { App } from 'aws-cdk-lib';
import { createNuwaStacks, type NuwaStacks } from 'nuwa';
import { HUB_CONFIG, TAILSCALE_AUTH_KEY_PARAMETER } from './hub-config';
import { buildJoinTailnetCommands } from './tailnet';

export function createHubStacks(app: App): NuwaStacks {
  return createNuwaStacks(app, HUB_CONFIG, {
    additionalUserDataCommands: buildJoinTailnetCommands({
      region: HUB_CONFIG.region,
      authKeyParameter: TAILSCALE_AUTH_KEY_PARAMETER,
    }),
  });
}
