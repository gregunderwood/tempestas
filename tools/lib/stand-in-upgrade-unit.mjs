// A stand-in for the root upgrade unit, for a stack with the fake driver: it runs the stack's server, or its hub, as its child.
// Usage: node tools/lib/stand-in-upgrade-unit.mjs <release source address> -- <app command>...
// Reads TEMPESTAS_UPGRADE_REQUESTS, TEMPESTAS_UPGRADE_STATUS_FILE, TEMPESTAS_DPKG_STATUS_FILE,
// TEMPESTAS_STAND_IN_RUNNING_RELEASE and PORT, and STAND_IN_APP_PACKAGE, tempestas-server by default.
// Takes a '<id> release <version>' request, writes installing, restarts the app onto a release the source
// serves and writes installed, or refuses one it does not serve, as tempestas-upgrade.service would.
// While the dpkg status lists v0.4.0's unit it answers as that unit did: a release request is refused as no
// tempestas package, and '<id> tempestas-upgrade <version>' upgrades it, restarting nothing, so it takes them after.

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
import {
  OLD_UNIT_REFUSAL,
  writeOldUnitRefusal,
  writeOldUnitStatus,
} from './old-upgrade-unit-status.mjs';
import { SupervisedApp, requireSetting } from './supervised-app.mjs';

const REQUEST_FILE = 'request';
const REQUEST_POLL_MILLISECONDS = 500;
// The server reads status.json every five seconds, so installing must outlast two reads to reach the page.
const INSTALLING_MILLISECONDS = 12_000;
// Long enough for the page to show the unit step before the release's request follows it.
const UNIT_STEP_MILLISECONDS = 8_000;
const ANSWERING_PATH_BY_PACKAGE = {
  'tempestas-server': '/api/nodes',
  'tempestas-hub': '/api/health',
};
const RELEASE_LINE = /^([A-Za-z0-9][A-Za-z0-9-]{0,63}) release (\S+)$/;
const UNIT_STEP_LINE = new RegExp(
  `^([A-Za-z0-9][A-Za-z0-9-]{0,63}) ${UPGRADE_UNIT_PACKAGE} ([0-9][A-Za-z0-9.+~]*)$`,
);

const [releaseSource, separator, ...appCommand] = process.argv.slice(2);
if (!releaseSource || separator !== '--' || appCommand.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-upgrade-unit.mjs <release source address> -- <app command>...',
  );
  process.exit(2);
}

const requestFolder = requireSetting('TEMPESTAS_UPGRADE_REQUESTS');
const statusFile = requireSetting('TEMPESTAS_UPGRADE_STATUS_FILE');
const dpkgStatusFile = requireSetting('TEMPESTAS_DPKG_STATUS_FILE');
const appPackage = process.env['STAND_IN_APP_PACKAGE'] ?? 'tempestas-server';
const app = new SupervisedApp(
  appCommand,
  `http://127.0.0.1:${requireSetting('PORT')}${ANSWERING_PATH_BY_PACKAGE[appPackage]}`,
);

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

function writePackageStatus(request, state, previousVersion, installedVersion) {
  writeOldUnitStatus(statusFile, {
    request: request.id,
    packageName: request.package,
    version: request.version,
    state,
    reason: '',
    previousVersion,
    installedVersion,
  });
  console.log(`stand-in-upgrade-unit: ${state} ${request.package}`);
}

function describeAppPackage(version, installedVersion) {
  return [
    {
      package: appPackage,
      previousVersion: app.runningRelease,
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

// A unit upgrading itself restarts no tempestas service, so the app keeps running through it.
async function upgradeUnit(request) {
  const previousVersion = readUnitVersion(dpkgStatusFile) ?? '';
  writePackageStatus(request, 'installing', previousVersion, previousVersion);
  await sleep(UNIT_STEP_MILLISECONDS);
  writeUnitVersion(dpkgStatusFile, request.version);
  writePackageStatus(request, 'installed', previousVersion, request.version);
}

function refuseAsOldUnit(request) {
  writeOldUnitRefusal(statusFile, request.id);
  console.log(`stand-in-upgrade-unit: refused ${OLD_UNIT_REFUSAL}`);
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
    describeAppPackage('', app.runningRelease),
  );
  if ((await readServedRelease()) !== request.release) {
    writeStatus(
      request,
      'refused',
      `Release ${request.release} is not in this machine's tempestas source.`,
      [],
    );
    return;
  }
  writeStatus(
    request,
    'installing',
    '',
    describeAppPackage(request.release, app.runningRelease),
  );
  await sleep(INSTALLING_MILLISECONDS);
  const previousRelease = app.runningRelease;
  await app.restartOnto(request.release);
  writeStatus(request, 'installed', '', [
    {
      package: appPackage,
      previousVersion: previousRelease,
      version: request.release,
      installedVersion: request.release,
    },
  ]);
}

async function watchForRequests() {
  while (!app.isStopping) {
    const request = takeRequest();
    if (request) await runRequest(request);
    await sleep(REQUEST_POLL_MILLISECONDS);
  }
}

watchForRequests().catch(async (error) => {
  console.error(`stand-in-upgrade-unit: ${error.message}`);
  await app.stop();
  process.exit(1);
});
