// Puts the stack's hub on a stand-in host, and swaps the host while it runs, so walkthroughs of both share one stack.
// Usage: node tools/lib/stand-in-hub-host.mjs <control port> <release source address> -- <hub command>...
// Starts as a container's host, under stand-in-nuwa.mjs. POST /hosts/container or /hosts/box starts the hub afresh on
// that host, on the release it first ran with nothing asked and nothing installed, and answers once the hub does.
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
  box: {
    installer: 'stand-in-upgrade-unit.mjs',
    environment: {
      HUB_UPGRADER: 'tempestas-upgrade',
      STAND_IN_APP_PACKAGE: 'tempestas-hub',
    },
  },
};
const HOST_PATH = /^\/hosts\/(container|box)$/;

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

function startInstaller(hostName) {
  const host = HOSTS[hostName];
  const child = spawn(
    process.execPath,
    [join(HERE, host.installer), releaseSource, '--', ...hubCommand],
    { env: { ...process.env, ...host.environment }, stdio: 'inherit' },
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

async function moveTo(hostName) {
  await endInstaller();
  leftovers.forEach((leftover) => rmSync(leftover, { force: true }));
  installer = startInstaller(hostName);
  await waitUntilAnswering(hubHealth);
  console.log(`stand-in-hub-host: the hub runs on a ${hostName}'s host`);
}

createServer((request, response) => {
  const hostName = HOST_PATH.exec(request.url ?? '')?.[1];
  if (request.method !== 'POST' || !hostName) {
    response.writeHead(404).end();
    return;
  }
  moveTo(hostName).then(
    () => response.writeHead(204).end(),
    (error) => response.writeHead(500).end(error.message),
  );
}).listen(Number(controlPort), '127.0.0.1');

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => void endInstaller().then(() => process.exit(0)));
}
