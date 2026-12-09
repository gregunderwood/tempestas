import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App, type Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { checkWithCdkNag } from 'nuwa';
import { describe, expect, it } from 'vitest';
import {
  HUB_CONFIG,
  SECRET_PARAMETER_PATH,
  TAILSCALE_OAUTH_SECRET_PARAMETER,
} from './hub-config';
import { createHubStacks } from './hub-stacks';
import { HUB_TAILNET_TAG } from './tailnet';

const CDK_CONTEXT_FILE = join(__dirname, '../cdk.context.json');
const NUWA_ENV_FILE = join(__dirname, '../../../deploy/hub/nuwa.env');
const TAILSCALE_AUTH_KEY_PREFIX = 'tskey-';

function synthesizeHubStacks(): ReturnType<typeof createHubStacks> {
  const app = new App({
    context: JSON.parse(readFileSync(CDK_CONTEXT_FILE, 'utf8')),
  });
  const stacks = createHubStacks(app);
  checkWithCdkNag(app);
  app.synth();
  return stacks;
}

function readHostUserData(hostStack: Stack): string {
  const instances =
    Template.fromStack(hostStack).findResources('AWS::EC2::Instance');
  const [instance] = Object.values(instances);
  return JSON.stringify(instance.Properties.UserData);
}

function readSecretNamesFromNuwaEnv(): string[] {
  const secretsLine = readFileSync(NUWA_ENV_FILE, 'utf8')
    .split('\n')
    .find((line) => line.startsWith('SECRETS='));
  return (secretsLine ?? '')
    .slice('SECRETS='.length)
    .split(' ')
    .filter((pair) => pair.length > 0)
    .map((pair) => pair.split('=')[1]);
}

describe('the hub host', () => {
  const stacks = synthesizeHubStacks();
  const userData = readHostUserData(stacks.host);

  it('joins the tailnet as tag:hub with the key read from SSM at boot', () => {
    expect(userData).toContain(`--advertise-tags=${HUB_TAILNET_TAG}`);
    expect(userData).toContain(
      `aws ssm get-parameter --region ${HUB_CONFIG.region} --name ${TAILSCALE_OAUTH_SECRET_PARAMETER} --with-decryption`,
    );
    expect(userData).not.toContain(TAILSCALE_AUTH_KEY_PREFIX);
  });

  it('stops the boot on an unreadable or empty key, and never puts the key on a command line', () => {
    expect(userData).toMatch(
      /\(umask 077 && aws ssm get-parameter [^)]*> \/run\/[\w-]+\)/,
    );
    expect(userData).toMatch(/\[ -s \/run\/[\w-]+ \]/);
    expect(userData).toMatch(/tailscale up --auth-key=file:\/run\//);
    expect(userData).not.toContain('--auth-key="$(');
  });

  it('removes the key file however the boot ends, a failed join included', () => {
    const removeOnExit = userData.indexOf("trap 'rm -f /run/");
    const readKey = userData.indexOf('aws ssm get-parameter');
    expect(removeOnExit).toBeGreaterThan(-1);
    expect(removeOnExit).toBeLessThan(readKey);
    expect(removeOnExit).toBeGreaterThan(userData.lastIndexOf('set +x'));
  });

  it('keeps the instance role out of reach of every container', () => {
    Template.fromStack(stacks.host).hasResourceProperties(
      'AWS::EC2::LaunchTemplate',
      {
        LaunchTemplateData: {
          MetadataOptions: {
            HttpTokens: 'required',
            HttpPutResponseHopLimit: 1,
          },
        },
      },
    );
  });

  it('joins the tailnet with tracing off, so the key stays out of the boot log', () => {
    const tracingOff = userData.lastIndexOf('set +x');
    const joinTailnet = userData.indexOf('tailscale up');
    const tracingOn = userData.lastIndexOf('set -x');
    expect(tracingOff).toBeGreaterThan(-1);
    expect(joinTailnet).toBeGreaterThan(tracingOff);
    expect(tracingOn).toBeGreaterThan(joinTailnet);
  });

  it('never publishes anything through Tailscale or accepts its SSH', () => {
    expect(userData).not.toMatch(/funnel|tailscale serve|--ssh/);
  });

  it('may read the tailnet key and every secret the release writes to .env', () => {
    const readableParameters = HUB_CONFIG.secretParameters;
    expect(readableParameters).toContain(TAILSCALE_OAUTH_SECRET_PARAMETER);
    for (const secretName of readSecretNamesFromNuwaEnv()) {
      expect(readableParameters).toContain(
        `${SECRET_PARAMETER_PATH}/${secretName}`,
      );
    }
  });
});

describe('the hub stacks', () => {
  const stacks = synthesizeHubStacks();

  it.each(['foundation', 'host', 'uptime'] as const)(
    'leave no cdk-nag finding unanswered in the %s stack',
    (stackName) => {
      const errors = Annotations.fromStack(stacks[stackName]).findError(
        '*',
        Match.anyValue(),
      );
      expect(errors).toEqual([]);
    },
  );

  it("point every site's subdomain at the host", () => {
    Template.fromStack(stacks.foundation).hasResourceProperties(
      'AWS::Route53::RecordSet',
      { Type: 'A', Name: '*.tempestas.app.' },
    );
  });

  it("allow only Let's Encrypt certificates for tempestas.app", () => {
    Template.fromStack(stacks.foundation).hasResourceProperties(
      'AWS::Route53::RecordSet',
      {
        Type: 'CAA',
        ResourceRecords: Match.arrayWith(['0 issue "letsencrypt.org"']),
      },
    );
  });
});
