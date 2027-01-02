// A stand-in for the leader's root broker-login helper, for a stack with no broker to change.
// Usage: node tools/lib/stand-in-broker-login-helper.mjs <folder>
// Takes requests/request and answers with status.json and passwords/<request id>, as apps/server/packaging/run-broker-login does.
// Keeps the logins it made, never their passwords, in logins.json, so a check can read which exist.
// Takes no request while a file named stopped is in the folder, as when the helper's unit is not running.

import { randomInt } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const POLL_MILLISECONDS = 50;
const PRIVATE_FILE_MODE = 0o600;
const PASSWORD_LENGTH = 32;
const PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const FOLLOWER_LOGIN_SUFFIX = '-server';

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error(
    'Usage: node tools/lib/stand-in-broker-login-helper.mjs <folder>',
  );
  process.exit(2);
}

const requestFile = join(folder, 'requests', 'request');
const stoppedFile = join(folder, 'stopped');
const loginsFile = join(folder, 'logins.json');
const logins = new Set(
  existsSync(loginsFile) ? JSON.parse(readFileSync(loginsFile, 'utf8')) : [],
);

const ACTIONS = { make: makeLogin, replace: replaceLogin, remove: removeLogin };

function makeLogin(requestId, login) {
  if (logins.has(login)) {
    return refuse(`${login} already has a login; ask to replace it.`);
  }
  logins.add(login);
  handOverPassword(requestId);
  return { state: 'made', reason: '' };
}

function replaceLogin(requestId, login) {
  if (!logins.has(login)) {
    return refuse(`${login} has no login to replace.`);
  }
  handOverPassword(requestId);
  return { state: 'replaced', reason: '' };
}

function removeLogin(_requestId, login) {
  if (!logins.delete(login)) {
    return refuse(`${login} has no login to remove.`);
  }
  return { state: 'removed', reason: '' };
}

function refuse(reason) {
  return { state: 'refused', reason };
}

function handOverPassword(requestId) {
  const password = Array.from(
    { length: PASSWORD_LENGTH },
    () => PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)],
  ).join('');
  writeFileSync(join(folder, 'passwords', requestId), `${password}\n`, {
    mode: PRIVATE_FILE_MODE,
  });
}

// Renamed into place, so the server never reads half of an answer.
function writeWhole(file, text) {
  writeFileSync(`${file}.partial`, text);
  renameSync(`${file}.partial`, file);
}

function answerWaitingRequest() {
  if (existsSync(stoppedFile) || !existsSync(requestFile)) return;
  const [requestId, action, kind, machine] = readFileSync(requestFile, 'utf8')
    .trimEnd()
    .split(' ');
  rmSync(requestFile);
  const login =
    kind === 'follower' ? `${machine}${FOLLOWER_LOGIN_SUFFIX}` : machine;
  const outcome = ACTIONS[action](requestId, login);
  writeWhole(loginsFile, JSON.stringify([...logins]));
  writeWhole(
    join(folder, 'status.json'),
    JSON.stringify({
      request: requestId,
      login,
      ...outcome,
      updatedAt: new Date().toISOString(),
    }),
  );
  console.log(`${action} ${login}: ${outcome.state}`);
}

mkdirSync(join(folder, 'requests'), { recursive: true });
writeWhole(loginsFile, JSON.stringify([...logins]));
mkdirSync(join(folder, 'passwords'), { recursive: true });
setInterval(answerWaitingRequest, POLL_MILLISECONDS);
