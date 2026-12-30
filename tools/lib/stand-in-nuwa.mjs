// A stand-in for nuwa on tempestas.app's host, for a stack with the fake sign-in: it runs the stack's hub as its child.
// Usage: node tools/lib/stand-in-nuwa.mjs <release source address> -- <hub command>...
// Reads HUB_RELEASE_REQUESTS, HUB_RELEASE_STATUS_FILE, TEMPESTAS_STAND_IN_RUNNING_RELEASE and PORT.
// Takes a 'v<version>' line from the request folder's version file, writes releasing, restarts the hub onto a release
// the source serves and writes released, or refuses one it does not serve, in the words nuwa writes to status.json.

import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SupervisedApp, requireSetting } from './supervised-app.mjs';

const REQUEST_FILE = 'version';
const REQUEST_POLL_MILLISECONDS = 500;
// The hub reads status.json every five seconds, so releasing must outlast two reads to reach the page.
const RELEASING_MILLISECONDS = 12_000;

const [releaseSource, separator, ...hubCommand] = process.argv.slice(2);
if (!releaseSource || separator !== '--' || hubCommand.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-nuwa.mjs <release source address> -- <hub command>...',
  );
  process.exit(2);
}

const requestFile = join(requireSetting('HUB_RELEASE_REQUESTS'), REQUEST_FILE);
const statusFile = requireSetting('HUB_RELEASE_STATUS_FILE');
const hub = new SupervisedApp(
  hubCommand,
  `http://127.0.0.1:${requireSetting('PORT')}/api/health`,
);

function writeStatus(status) {
  const partial = `${statusFile}.new`;
  const updatedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  writeFileSync(partial, JSON.stringify({ ...status, updatedAt }));
  renameSync(partial, statusFile);
  console.log(`stand-in-nuwa: ${status.state} ${status.requested}`);
}

function takeRequest() {
  if (!existsSync(requestFile)) return null;
  const requested = readFileSync(requestFile, 'utf8').trim();
  rmSync(requestFile);
  return requested;
}

async function readServedTag() {
  const response = await fetch(`${releaseSource}/releases/latest`);
  return (await response.json()).tag_name;
}

async function release(requested) {
  const previous = `v${hub.runningRelease}`;
  if ((await readServedTag()) !== requested) {
    writeStatus({
      requested,
      previous,
      state: 'refused',
      reason: `${requested} was never staged on this host.`,
    });
    return;
  }
  writeStatus({ requested, previous, state: 'releasing', reason: '' });
  await sleep(RELEASING_MILLISECONDS);
  await hub.restartOnto(requested.replace(/^v/, ''));
  writeStatus({
    requested,
    previous,
    state: 'released',
    reason: `${requested} is serving.`,
  });
}

async function watchForRequests() {
  while (!hub.isStopping) {
    const requested = takeRequest();
    if (requested) await release(requested);
    await sleep(REQUEST_POLL_MILLISECONDS);
  }
}

watchForRequests().catch(async (error) => {
  console.error(`stand-in-nuwa: ${error.message}`);
  await hub.stop();
  process.exit(1);
});
