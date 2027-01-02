// Puts the stack's hub on a stand-in host, and swaps the host while it runs, so walkthroughs of both share one stack.
// Usage: node tools/lib/stand-in-hub-host.mjs <control port> <release source address> -- <hub command>...
// Starts as a container's host, under stand-in-nuwa.mjs. POST /hosts/container or /hosts/machine starts the hub afresh on
// that host, on the release it first ran with nothing asked and nothing installed, and answers once the hub does.
// ?siteHealthIntervalSeconds=300 has that hub read its sites' health that seldom, until the next start.
// Reads what the two stand-in installers read.

import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  endChild,
  requireSetting,
  waitUntilAnswering,
} from './supervised-app.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOSTS = {
  container: {
    installer: 'stand-in-nuwa.mjs',
    environment: { HUB_UPGRADER: 'nuwa' },
  },
  machine: {
    installer: 'stand-in-upgrade-unit.mjs',
    environment: {
      HUB_UPGRADER: 'tempestas-upgrade',
      STAND_IN_APP_PACKAGE: 'tempestas-hub',
    },
  },
};
const HOST_PATH = /^\/hosts\/(container|machine)$/;
const WHOLE_SECONDS = /^[1-9]\d*$/;

const [controlPort, releaseSource, separator, ...hubCommand] =
  process.argv.slice(2);
if (!releaseSource || separator !== '--' || hubCommand.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-hub-host.mjs <control port> <release source address> -- <hub command>...',
  );
  process.exit(2);
}

const hubHealth = `http://127.0.0.1:${requireSetting('PORT')}/api/health`;
const leftovers = [
  requireSetting('HUB_RELEASE_STATUS_FILE'),
  join(requireSetting('HUB_RELEASE_REQUESTS'), 'version'),
  requireSetting('TEMPESTAS_UPGRADE_STATUS_FILE'),
  join(requireSetting('TEMPESTAS_UPGRADE_REQUESTS'), 'request'),
  join(requireSetting('TEMPESTAS_MIRROR_SYNC_REQUESTS'), 'request'),
];
let installer = startInstaller('container');

function startInstaller(hostName, hubSettings = {}) {
  const host = HOSTS[hostName];
  const child = spawn(
    process.execPath,
    [join(HERE, host.installer), releaseSource, '--', ...hubCommand],
    {
      env: { ...process.env, ...host.environment, ...hubSettings },
      stdio: 'inherit',
    },
  );
  child.on('exit', () => {
    if (child === installer) process.exit(1);
  });
  return child;
}

async function endInstaller() {
  const child = installer;
  installer = null;
  await endChild(child);
}

async function moveTo(hostName, hubSettings) {
  await endInstaller();
  leftovers.forEach((leftover) => rmSync(leftover, { force: true }));
  installer = startInstaller(hostName, hubSettings);
  await waitUntilAnswering(hubHealth);
  console.log(`stand-in-hub-host: the hub runs on a ${hostName}'s host`);
}

function readHubSettings(searchParams) {
  const seconds = searchParams.get('siteHealthIntervalSeconds') ?? '';
  return WHOLE_SECONDS.test(seconds)
    ? { HUB_SITE_HEALTH_INTERVAL_SECONDS: seconds }
    : {};
}

createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://stand-in');
  const hostName = HOST_PATH.exec(pathname)?.[1];
  if (request.method !== 'POST' || !hostName) {
    response.writeHead(404).end();
    return;
  }
  moveTo(hostName, readHubSettings(searchParams)).then(
    () => response.writeHead(204).end(),
    (error) => response.writeHead(500).end(error.message),
  );
}).listen(Number(controlPort), '127.0.0.1');

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => void endInstaller().then(() => process.exit(0)));
}
