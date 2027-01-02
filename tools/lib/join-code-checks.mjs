// Run by tools/check-join-code.sh against its throwaway stack: exchanges join codes by direct calls, masked in what it prints.

import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mqtt from 'mqtt';
import { io } from 'socket.io-client';

const SERVER_URL = process.env['CHECK_SERVER_URL'];
const HELPER_FOLDER = process.env['CHECK_HELPER_FOLDER'];
const STOPPED_FILE = join(HELPER_FOLDER, 'stopped');
const WAIT_ATTEMPTS = 120;
const WAIT_MILLISECONDS = 500;
const MOST_GUESSES = 20;
const MASK = '[masked]';
const READS = [
  'machines',
  'machines/kinds',
  'nodes',
  'devices',
  'devices/transitions',
  'zones',
  'zone-history',
  'health',
  'calibrations',
  'calibrations/changes',
  'rules/latest-cycle',
  'rules/last-evaluation',
  'readings/latest',
];

const secrets = [];
const socketEvents = [];

async function main() {
  const broker = await mqtt.connectAsync(process.env['CHECK_BROKER_URL']);
  const socket = await watchSocket();
  await waitForLeader();

  await checkJoining(broker);
  await checkUnknownNodeStaysPending(broker);
  await checkCancelledBeforeUse();
  await checkCancelledAfterUse();
  await checkNameUsedBefore(broker);
  await checkExpiry();
  await checkGuessing();
  await checkNothingSecretKept();

  socket.close();
  await broker.endAsync();
  console.log('\nEvery check passed.');
}

async function checkJoining(broker) {
  announce('A code gives one machine its login, once');
  const { code } = await addMachine('bench-machine');

  stopHelper();
  await expectJoin(code, 503, 'with the helper stopped');
  expectLogins([]);
  startHelper();

  await expectJoin(code, 200, 'the same code, with the helper back');
  expectLogins(['bench-machine']);
  await expectJoin(code, 403, 'a second use');

  await sayHello(broker, 'bench-machine');
  const node = await waitForNode('bench-machine');
  expectEqual(node.status, 'admitted', 'bench-machine after its first hello');
  expectEqual(node.zoneId ?? null, null, 'its zone');
  expectEqual(node.deviceCount, 0, 'its devices');
  await expectWaiting([]);
}

async function checkUnknownNodeStaysPending(broker) {
  announce('A machine nobody added still waits for a person');
  await sayHello(broker, 'stranger-machine');
  const node = await waitForNode('stranger-machine');
  expectEqual(node.status, 'pending', 'stranger-machine after its first hello');
}

async function checkCancelledBeforeUse() {
  announce('A cancelled code is refused and leaves no login');
  const { machine, code } = await addMachine('cancelled-machine');
  await cancelMachine(machine);
  await expectJoin(code, 403, 'a cancelled code');
  expectLogins(['bench-machine']);
}

async function checkCancelledAfterUse() {
  announce('Cancelling a machine that never said hello removes its login');
  const { machine, code } = await addMachine('silent-machine');
  await expectJoin(code, 200, 'its code');
  expectLogins(['bench-machine', 'silent-machine']);
  await cancelMachine(machine);
  expectLogins(['bench-machine']);
}

async function checkNameUsedBefore(broker) {
  announce('A login left under a name no node has is taken over');
  const strangerId = (await waitForNode('stranger-machine')).id;
  const removal = await send('DELETE', `nodes/${strangerId}`);
  expectEqual(removal.status, 204, 'removing the pending stranger-machine');
  await leaveLogin('stranger-machine');
  const { code } = await addMachine('stranger-machine');
  await expectJoin(code, 200, 'its code');
  expectLogins(['bench-machine', 'stranger-machine']);
  await sayHello(broker, 'stranger-machine');
  const node = await waitForNode('stranger-machine');
  expectEqual(node.status, 'admitted', 'stranger-machine after its next hello');
}

async function checkExpiry() {
  announce('An expired code is refused and leaves no login');
  const { machine, code } = await addMachine('late-machine');
  const lifetimeSeconds = Math.round(
    (Date.parse(machine.expiresAt) - Date.parse(machine.createdAt)) / 1000,
  );
  console.log(
    `  this check shortens the 15 minutes to ${lifetimeSeconds} s, and waits them out`,
  );
  await sleep(Date.parse(machine.expiresAt) - Date.now() + WAIT_MILLISECONDS);
  await expectJoin(code, 403, 'an expired code');
  await waitUntil(
    async () => (await read('machines')).length === 0,
    'the expired machine to leave the list',
  );
  expectLogins(['bench-machine', 'stranger-machine']);
}

async function checkGuessing() {
  announce('Guessing is turned away');
  for (let guess = 1; guess <= MOST_GUESSES; guess += 1) {
    const response = await postJoin(
      `0000-0000-${String(guess).padStart(4, '0')}`,
    );
    if (response.status === 429) {
      console.log(
        `  429 on guess ${guess}, counting the exchanges above in the same minute`,
      );
      return;
    }
    expectEqual(response.status, 403, `guess ${guess}`);
  }
  throw new Error(`${MOST_GUESSES} guesses were all taken`);
}

async function checkNothingSecretKept() {
  announce('No code or password is kept or shown');
  const reads = await Promise.all(READS.map(read));
  // Each place is first shown to hold the machine's name, so an empty search is not an empty place.
  const places = {
    'the server log': readFileSync(process.env['CHECK_SERVER_LOG'], 'utf8'),
    'the database': dumpDatabase(),
    [`${READS.length} reads of the API`]: JSON.stringify(reads),
    [`${socketEvents.length} socket events`]: JSON.stringify(socketEvents),
  };
  for (const [place, contents] of Object.entries(places)) {
    if (!contents.includes('bench-machine')) {
      throw new Error(
        `${place} never names bench-machine, so nothing was searched`,
      );
    }
    if (secrets.some((secret) => contents.includes(secret))) {
      throw new Error(`${place} holds a code or a password`);
    }
    console.log(`  none of the ${secrets.length} secrets is in ${place}`);
  }
}

async function addMachine(name) {
  const response = await send('POST', 'machines', { name, kind: 'agent' });
  expectEqual(response.status, 201, `adding ${name}`);
  const added = await response.json();
  secrets.push(added.code, added.code.replaceAll('-', ''));
  console.log(`  ${added.command.replace(added.code, MASK)}`);
  return added;
}

async function cancelMachine(machine) {
  const response = await send('DELETE', `machines/${machine.id}`);
  expectEqual(response.status, 204, `cancelling ${machine.name}`);
}

async function expectJoin(code, status, what) {
  const response = await postJoin(code);
  const answer = await response.json();
  if (answer.nodeLogin) secrets.push(answer.nodeLogin.password);
  expectEqual(response.status, status, what);
  if (status === 200) {
    expectEqual(response.headers.get('cache-control'), 'no-store', 'caching');
    const nodeLogin = { ...answer.nodeLogin, password: MASK };
    console.log(`  ${JSON.stringify({ ...answer, nodeLogin })}`);
  } else {
    console.log(`  ${answer.code}: ${answer.message}`);
  }
}

function postJoin(code) {
  return send('POST', 'machines/join', { code });
}

async function expectWaiting(names) {
  const waiting = (await read('machines')).map((machine) => machine.name);
  expectEqual(
    JSON.stringify(waiting),
    JSON.stringify(names),
    'machines waiting',
  );
}

function readLogins() {
  return JSON.parse(readFileSync(join(HELPER_FOLDER, 'logins.json'), 'utf8'));
}

function expectLogins(names) {
  expectEqual(
    JSON.stringify(readLogins()),
    JSON.stringify(names),
    'logins on the broker',
  );
}

function expectEqual(actual, expected, what) {
  if (actual !== expected) {
    throw new Error(`${what}: ${actual}, not ${expected}`);
  }
  console.log(`  ${what}: ${actual}`);
}

async function leaveLogin(name) {
  const requestId = `left-${name}`;
  const requestFile = join(HELPER_FOLDER, 'requests', 'request');
  writeFileSync(`${requestFile}.partial`, `${requestId} make node ${name}\n`);
  renameSync(`${requestFile}.partial`, requestFile);
  await waitUntil(
    async () => readLogins().includes(name),
    `a login left for ${name}`,
  );
  const passwordFile = join(HELPER_FOLDER, 'passwords', requestId);
  secrets.push(readFileSync(passwordFile, 'utf8').trimEnd());
  expectLogins(['bench-machine', name]);
}

function stopHelper() {
  writeFileSync(STOPPED_FILE, '');
}

function startHelper() {
  rmSync(STOPPED_FILE);
}

function send(method, path, body) {
  return fetch(`${SERVER_URL}/api/${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
}

async function read(path) {
  const response = await send('GET', path);
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
  return response.json();
}

function dumpDatabase() {
  return execFileSync(
    'docker',
    [
      'exec',
      process.env['CHECK_DATABASE_CONTAINER'],
      'pg_dump',
      '-U',
      process.env['CHECK_DATABASE_USER'],
      '--data-only',
      process.env['CHECK_DATABASE_NAME'],
    ],
    { encoding: 'utf8' },
  );
}

async function sayHello(broker, node) {
  const hello = {
    schema: 'hello/1',
    node,
    ts: new Date().toISOString(),
    kind: 'rpi',
    agentName: 'agent-linux',
    agentVersion: '1.6.1',
    environment: process.env['CHECK_ENVIRONMENT'],
    bootId: `${node}-boot`,
    capabilities: { contractVersion: 1, contractMinor: 2 },
  };
  await broker.publishAsync(
    `tempestas/v1/node/${node}/hello`,
    JSON.stringify(hello),
    { qos: 1 },
  );
}

async function watchSocket() {
  const socket = io(SERVER_URL, { transports: ['websocket'] });
  socket.onAny((event, payload) => socketEvents.push({ event, payload }));
  await waitUntil(async () => socket.connected, 'the socket to connect');
  return socket;
}

async function waitForLeader() {
  await waitUntil(
    async () => socketEvents.some(({ payload }) => payload?.isLeading === true),
    'the server to lead',
  );
}

async function waitForNode(name) {
  let found;
  await waitUntil(async () => {
    found = (await read('nodes')).find((node) => node.slug === name);
    return found !== undefined;
  }, `${name} to be registered`);
  return found;
}

async function waitUntil(isDone, what) {
  for (let attempt = 0; attempt < WAIT_ATTEMPTS; attempt += 1) {
    if (await isDone()) return;
    await sleep(WAIT_MILLISECONDS);
  }
  throw new Error(`Waited too long for ${what}`);
}

function announce(check) {
  console.log(`\n${check}`);
}

main().catch((error) => {
  console.error(`check-join-code: ${error.message}`);
  process.exit(1);
});
