import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = join(__dirname, '../../..');
const NUWA_ENV_FILE = join(REPOSITORY_ROOT, 'deploy/hub/nuwa.env');
const HUB_SERVICE = 'hub';
const REQUEST_MOUNT_TARGET = '/run/nuwa/release-request';
const STATUS_MOUNT_TARGET = '/run/nuwa/release-status';
// Compose refuses to render without them; their values never reach the host.
const PLACEHOLDER_ENVIRONMENT = {
  HUB_IMAGE: 'hub-image',
  CADDY_IMAGE: 'caddy-image',
  DATABASE_PASSWORD: 'placeholder',
  SITE_DOMAIN: 'tempestas.app',
  HUB_OWNER_EMAIL: 'owner@example.com',
  HUB_SESSION_KEY: 'placeholder',
  OIDC_CLIENT_ID: 'placeholder',
  OIDC_CLIENT_SECRET: 'placeholder',
};

interface ComposeVolume {
  type: string;
  source?: string;
  target: string;
  read_only?: boolean;
}

interface ComposeService {
  user?: string;
  volumes?: ComposeVolume[];
}

interface ComposeConfig {
  services: Record<string, ComposeService>;
}

function readNuwaSetting(name: string): string | undefined {
  const settingLine = readFileSync(NUWA_ENV_FILE, 'utf8')
    .split('\n')
    .find((line) => line.startsWith(`${name}=`));
  return settingLine?.slice(name.length + 1);
}

function readDataDirectory(): string {
  return (
    readNuwaSetting('DATA_DIRECTORY') ??
    `/var/lib/${readNuwaSetting('APP_NAME')}`
  );
}

// As nuwa does on the host: COMPOSE_FILES, from the release's directory.
function renderProductionCompose(): ComposeConfig {
  const composeFiles = (readNuwaSetting('COMPOSE_FILES') ?? '').split(':');
  const fileArguments = composeFiles.flatMap((composeFile) => [
    '-f',
    join(REPOSITORY_ROOT, composeFile),
  ]);
  const rendered = execFileSync(
    'docker',
    ['compose', ...fileArguments, 'config', '--format', 'json'],
    {
      cwd: REPOSITORY_ROOT,
      env: { ...process.env, ...PLACEHOLDER_ENVIRONMENT },
      encoding: 'utf8',
    },
  );
  return JSON.parse(rendered) as ComposeConfig;
}

function listBindMounts(service: ComposeService): ComposeVolume[] {
  return (service.volumes ?? []).filter((volume) => volume.type === 'bind');
}

// A mount of the folder, of anything inside it, or of a parent that holds it, all reach the folder.
function reachesFolder(mountSource: string, folder: string): boolean {
  const fromSource = relative(mountSource, folder);
  const fromFolder = relative(folder, mountSource);
  return !fromSource.startsWith('..') || !fromFolder.startsWith('..');
}

describe("the hub's release request folders on tempestas.app", () => {
  const dataDirectory = readDataDirectory();
  const requestFolder =
    readNuwaSetting('RELEASE_REQUEST_DIRECTORY') ??
    `${dataDirectory}/release-request`;
  const statusFolder =
    readNuwaSetting('RELEASE_STATUS_DIRECTORY') ??
    `${dataDirectory}/release-status`;
  const compose = renderProductionCompose();
  const hub = compose.services[HUB_SERVICE];

  it('releases only on request, so a tag stages and nothing goes live by itself', () => {
    expect(readNuwaSetting('RELEASE_ON')).toBe('request');
  });

  it('gives the hub the request folder to write and the status folder to read, and nothing else of the host', () => {
    const hubMounts = listBindMounts(hub).map((volume) => ({
      source: volume.source,
      target: volume.target,
      isReadOnly: volume.read_only === true,
    }));
    expect(hubMounts).toEqual(
      expect.arrayContaining([
        {
          source: requestFolder,
          target: REQUEST_MOUNT_TARGET,
          isReadOnly: false,
        },
        { source: statusFolder, target: STATUS_MOUNT_TARGET, isReadOnly: true },
      ]),
    );
    expect(hubMounts).toHaveLength(2);
  });

  it('runs the hub as the only user nuwa lets write a request', () => {
    expect(hub.user).toBe(readNuwaSetting('RELEASE_REQUESTER_UID'));
  });

  const otherServices = Object.keys(compose.services).filter(
    (serviceName) => serviceName !== HUB_SERVICE,
  );

  it.each(otherServices)('lets %s reach neither folder', (serviceName) => {
    const mountSources = listBindMounts(compose.services[serviceName]).map(
      (volume) => volume.source ?? '',
    );
    for (const folder of [requestFolder, statusFolder]) {
      expect(
        mountSources.filter((source) => reachesFolder(source, folder)),
      ).toEqual([]);
    }
  });
});
