// A stand-in for the root upgrade unit, for a stack with the fake driver: it runs the stack's server as its child.
// Usage: node tools/lib/stand-in-upgrade-unit.mjs <release source address> -- <server command>...
// Reads TEMPESTAS_UPGRADE_REQUESTS, TEMPESTAS_UPGRADE_STATUS_FILE, TEMPESTAS_DPKG_STATUS_FILE,
// TEMPESTAS_STAND_IN_RUNNING_RELEASE and PORT.
// Takes a '<id> release <version>' request, writes installing, restarts the server onto a release the source
// serves and writes installed, or refuses one it does not serve, as tempestas-upgrade.service would.
// While the dpkg status lists v0.4.0's unit it answers as that unit did: a release request is refused as no
// tempestas package, and '<id> tempestas-upgrade <version>' upgrades it, restarting nothing, so it takes them after.

import { spawn } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  UPGRADE_UNIT_PACKAGE,
  doesUnitPredateReleaseRequests,
  readUnitVersion,
  writeUnitVersion,
} from './stand-in-dpkg-status.mjs';

const REQUEST_FILE = 'request';
const REQUEST_POLL_MILLISECONDS = 500;
// The server reads status.json every five seconds, so installing must outlast two reads to reach the page.
const INSTALLING_MILLISECONDS = 12_000;
const RESTART_GAP_MILLISECONDS = 2_000;
// Long enough for the page to show the unit step before the release's request follows it.
const UNIT_STEP_MILLISECONDS = 8_000;
const OLD_UNIT_REFUSAL = 'Only a tempestas package can be upgraded.';
const SERVER_ANSWER_ATTEMPTS = 120;
const SERVER_PACKAGE = 'tempestas-server';
const RELEASE_LINE = /^([A-Za-z0-9][A-Za-z0-9-]{0,63}) release (\S+)$/;
const UNIT_STEP_LINE = new RegExp(
  `^([A-Za-z0-9][A-Za-z0-9-]{0,63}) ${UPGRADE_UNIT_PACKAGE} ([0-9][A-Za-z0-9.+~]*)$`,
);

const [releaseSource, separator, ...serverCommand] = process.argv.slice(2);
if (!releaseSource || separator !== '--' || serverCommand.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-upgrade-unit.mjs <release source address> -- <server command>...',
  );
  process.exit(2);
}

const requestFolder = requireSetting('TEMPESTAS_UPGRADE_REQUESTS');
const statusFile = requireSetting('TEMPESTAS_UPGRADE_STATUS_FILE');
const dpkgStatusFile = requireSetting('TEMPESTAS_DPKG_STATUS_FILE');
const serverPort = requireSetting('PORT');
let runningRelease = requireSetting('TEMPESTAS_STAND_IN_RUNNING_RELEASE');
let server = startServer();
let isStopping = false;

function requireSetting(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`stand-in-upgrade-unit: ${name} is not set`);
    process.exit(2);
  }
  return value;
}

function startServer() {
  const child = spawn(serverCommand[0], serverCommand.slice(1), {
    env: { ...process.env, TEMPESTAS_STAND_IN_RUNNING_RELEASE: runningRelease },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    if (child === server && !isStopping) {
      console.error(
        `stand-in-upgrade-unit: the server exited (${code ?? signal})`,
      );
      process.exit(1);
    }
  });
  return child;
}

async function restartServer() {
  const previous = server;
  const exited = new Promise((resolve) => previous.once('exit', resolve));
  server = null;
  previous.kill('SIGTERM');
  await exited;
  await sleep(RESTART_GAP_MILLISECONDS);
  server = startServer();
  await waitUntilServerAnswers();
}

async function waitUntilServerAnswers() {
  for (let attempt = 0; attempt < SERVER_ANSWER_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${serverPort}/api/nodes`);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await sleep(REQUEST_POLL_MILLISECONDS);
  }
  throw new Error('the restarted server never answered');
}

function writeStatus(request, state, reason, packages) {
  const partial = `${statusFile}.new`;
  writeFileSync(
    partial,
    JSON.stringify({
      request: request.id,
      release: request.release,
      state,
      reason,
      packages,
      updatedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  );
  renameSync(partial, statusFile);
  console.log(`stand-in-upgrade-unit: ${state} ${request.release} ${reason}`);
}

// As v0.4.0's unit wrote status.json: one package's fields, kept empty from the first one it refused.
function writePackageStatus(
  request,
  state,
  reason,
  previousVersion,
  installedVersion,
) {
  const partial = `${statusFile}.new`;
  writeFileSync(
    partial,
    JSON.stringify({
      request: request.id,
      package: request.package ?? '',
      version: request.version ?? '',
      state,
      reason,
      previousVersion,
      installedVersion,
      updatedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  );
  renameSync(partial, statusFile);
  console.log(
    `stand-in-upgrade-unit: ${state} ${request.package ?? ''} ${reason}`,
  );
}

function describeServerPackage(version, installedVersion) {
  return [
    {
      package: SERVER_PACKAGE,
      previousVersion: runningRelease,
      version,
      installedVersion,
    },
  ];
}

// Moved out first, as the real unit does, so a request is taken once.
function takeRequest() {
  const requestFile = join(requestFolder, REQUEST_FILE);
  if (!existsSync(requestFile)) return null;
  const takenFile = join(requestFolder, `.taken-${process.pid}`);
  renameSync(requestFile, takenFile);
  const line = readFileSync(takenFile, 'utf8').trim();
  rmSync(takenFile);
  const unitStep = UNIT_STEP_LINE.exec(line);
  if (unitStep) {
    return {
      id: unitStep[1],
      package: UPGRADE_UNIT_PACKAGE,
      version: unitStep[2],
    };
  }
  const match = RELEASE_LINE.exec(line);
  return match
    ? { id: match[1], release: match[2] }
    : { id: 'unknown', release: '' };
}

// A unit upgrading itself restarts no tempestas service, so the server keeps running through it.
async function upgradeUnit(request) {
  const previousVersion = readUnitVersion(dpkgStatusFile) ?? '';
  writePackageStatus(
    request,
    'installing',
    '',
    previousVersion,
    previousVersion,
  );
  await sleep(UNIT_STEP_MILLISECONDS);
  writeUnitVersion(dpkgStatusFile, request.version);
  writePackageStatus(
    request,
    'installed',
    '',
    previousVersion,
    request.version,
  );
}

function refuseAsOldUnit(request) {
  writePackageStatus({ id: request.id }, 'refused', OLD_UNIT_REFUSAL, '', '');
}

async function readServedRelease() {
  const response = await fetch(`${releaseSource}/release-notes.json`);
  const { tag } = await response.json();
  return tag.replace(/^v/, '');
}

async function runRequest(request) {
  if (request.package === UPGRADE_UNIT_PACKAGE) {
    await upgradeUnit(request);
    return;
  }
  if (doesUnitPredateReleaseRequests(readUnitVersion(dpkgStatusFile))) {
    refuseAsOldUnit(request);
    return;
  }
  if (!request.release) {
    writeStatus(
      request,
      'refused',
      'The stand-in takes only a release request.',
      [],
    );
    return;
  }
  writeStatus(
    request,
    'installing',
    '',
    describeServerPackage('', runningRelease),
  );
  if ((await readServedRelease()) !== request.release) {
    writeStatus(
      request,
      'refused',
      `Release ${request.release} is not in this box's tempestas source.`,
      [],
    );
    return;
  }
  writeStatus(
    request,
    'installing',
    '',
    describeServerPackage(request.release, runningRelease),
  );
  await sleep(INSTALLING_MILLISECONDS);
  const previousRelease = runningRelease;
  runningRelease = request.release;
  await restartServer();
  writeStatus(request, 'installed', '', [
    {
      package: SERVER_PACKAGE,
      previousVersion: previousRelease,
      version: request.release,
      installedVersion: request.release,
    },
  ]);
}

async function watchForRequests() {
  while (!isStopping) {
    const request = takeRequest();
    if (request) await runRequest(request);
    await sleep(REQUEST_POLL_MILLISECONDS);
  }
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    isStopping = true;
    server?.kill('SIGTERM');
    process.exit(0);
  });
}

watchForRequests().catch((error) => {
  console.error(`stand-in-upgrade-unit: ${error.message}`);
  server?.kill('SIGTERM');
  process.exit(1);
});
