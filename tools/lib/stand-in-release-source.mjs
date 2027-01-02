// A stand-in for a machine's tempestas apt source and its mirror, for a stack with the fake driver.
// Usage: node tools/lib/stand-in-release-source.mjs <folder> <port> <release version>...
// Signs each index with a throwaway key, serves the first release, moves to the next on POST /stand-in/next-release,
// and serves a listed one on POST /stand-in/serve/<version>. POST /stand-in/old-upgrade-unit puts v0.4.0's unit back.
// Writes the apt source, keyring, dpkg status, upgrade status and request folder and Sync now folder the server is
// or hub is pointed at with server-settings.env. STAND_IN_JOIN_COMMAND=1 serves a /join that joins nothing, for Add hardware.
// STAND_IN_UPGRADE_UNIT_VERSION sets the unit dpkg lists, the newest release's by default.
// STAND_IN_HUB_CONTRACTS, such as 1.1-1.1, adds a tempestas-hub serving those contracts to every release, and answers
// /releases/latest as GitHub does for a hub in a container.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import {
  UPGRADE_UNIT_PACKAGE,
  toDebianVersion,
  writeUnitVersion,
} from './stand-in-dpkg-status.mjs';

const NEXT_RELEASE_PATH = '/stand-in/next-release';
const SERVE_RELEASE_PATH = /^\/stand-in\/serve\/([0-9A-Za-z.-]+)$/;
const OLD_UPGRADE_UNIT_PATH = '/stand-in/old-upgrade-unit';
const OLD_UPGRADE_UNIT_VERSION = '0.4.0';
const JOIN_COMMAND_PATH = '/join';
const JOIN_COMMAND_PLACEHOLDER =
  '#!/bin/sh\necho "A stand-in join command: it joins nothing." >&2\nexit 1\n';
const DPKG_STATUS_FILE = 'dpkg-status';
// Shaped as GitHub generates a release's notes, with placeholder logins and pull requests.
const CHANGES = [
  'feat(web): a System page that upgrades the controller to a release, with live progress',
  'fix(upgrade): upgrade an old upgrade unit first, then the release',
];
const PACKAGE_SIZE = 1024;
const ARCHITECTURES = ['amd64', 'arm64'];
const MIRROR_UNIT_LINKS = [
  'timers.target.wants/tempestas-mirror-sync.timer',
  'paths.target.wants/tempestas-mirror-sync-request.path',
];

function runGpg(gnupgHome, gpgArguments, input) {
  return execFileSync('gpg', ['--batch', '--quiet', ...gpgArguments], {
    env: { ...process.env, GNUPGHOME: gnupgHome },
    input,
  });
}

function makeThrowawayKey(folder) {
  const gnupgHome = join(folder, 'gnupg');
  mkdirSync(gnupgHome, { mode: 0o700 });
  runGpg(gnupgHome, [
    '--passphrase',
    '',
    '--quick-generate-key',
    'stand-in release <stand-in@tempestas.invalid>',
    'ed25519',
    'sign',
    'never',
  ]);
  const keyring = join(folder, 'keyring.gpg');
  writeFileSync(keyring, runGpg(gnupgHome, ['--export']));
  return { gnupgHome, keyring };
}

function describePackage(name, version, architecture, tag) {
  const fileName = `${name}_${version}_${architecture}.deb`;
  return [
    `Package: ${name}`,
    `Version: ${version}`,
    `Architecture: ${architecture}`,
    `Filename: pool/${tag}/${fileName}`,
    `Size: ${PACKAGE_SIZE}`,
    `SHA256: ${createHash('sha256').update(fileName).digest('hex')}`,
    '',
  ].join('\n');
}

// Only a stack with a hub asks for one, so a controller's walkthrough lists the packages a controller has.
function describeHubPackages(version, tag) {
  return hubContracts
    ? ARCHITECTURES.map((architecture) =>
        describePackage('tempestas-hub', version, architecture, tag).replace(
          /^Filename: /m,
          `X-Tempestas-Hub-Contract: ${hubContracts}\nFilename: `,
        ),
      )
    : [];
}

// Each release moves the server and the mirror; the agent stays at the version the first one carried.
function composePackages(version) {
  const tag = `v${version}`;
  return [
    ...ARCHITECTURES.map((architecture) =>
      describePackage('tempestas-server', version, architecture, tag),
    ),
    ...describeHubPackages(version, tag),
    describePackage('tempestas-mirror', version, 'all', tag),
    describePackage('tempestas-agent', '1.6.1', 'all', tag),
    describePackage(UPGRADE_UNIT_PACKAGE, toDebianVersion(version), 'all', tag),
  ].join('\n');
}

function signIndex(gnupgHome, packages) {
  const packagesBytes = Buffer.from(packages);
  const release = [
    'Origin: tempestas',
    'Label: tempestas',
    `Date: ${new Date().toUTCString()}`,
    `Architectures: all ${ARCHITECTURES.join(' ')}`,
    'SHA256:',
    ` ${createHash('sha256').update(packagesBytes).digest('hex')} ${packagesBytes.length} Packages`,
    '',
  ].join('\n');
  return runGpg(gnupgHome, ['--clearsign'], release).toString('utf8');
}

function composeNotes(version) {
  return [
    "## What's Changed",
    ...CHANGES.map(
      (change, position) =>
        `* ${change} by @example-owner in https://github.com/example/tempestas/pull/${position + 1}`,
    ),
    '',
    `**Full Changelog**: https://github.com/example/tempestas/compare/v0.4.0...v${version}`,
  ].join('\n');
}

function listJoinCommand() {
  return process.env['STAND_IN_JOIN_COMMAND'] === '1'
    ? [[JOIN_COMMAND_PATH, JOIN_COMMAND_PLACEHOLDER]]
    : [];
}

function composeGithubRelease(version, publishedAt) {
  const assetsAddress = `http://127.0.0.1:${portText}`;
  return JSON.stringify({
    tag_name: `v${version}`,
    body: composeNotes(version),
    published_at: publishedAt,
    assets: [
      ['InRelease', '/release/InRelease'],
      ['Packages', '/release/Packages'],
      ['hub-staged.txt', '/release/hub-staged.txt'],
    ].map(([name, path]) => ({
      name,
      browser_download_url: `${assetsAddress}${path}`,
    })),
  });
}

function serveRelease(gnupgHome, version) {
  const packages = composePackages(version);
  const syncedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return new Map([
    ...listJoinCommand(),
    ['/release/InRelease', signIndex(gnupgHome, packages)],
    ['/release/Packages', packages],
    ['/releases/latest', composeGithubRelease(version, syncedAt)],
    [
      '/release-notes.json',
      JSON.stringify({
        tag: `v${version}`,
        notes: composeNotes(version),
        publishedAt: syncedAt,
      }),
    ],
    [
      '/sync-status.json',
      JSON.stringify({
        outcome: 'synced',
        message: `Serving v${version}: ${ARCHITECTURES.length + 3} packages, each checked against its signed index.`,
        attemptedAt: syncedAt,
        lastSyncedAt: syncedAt,
      }),
    ],
  ]);
}

// The links `systemctl enable` leaves for a mirror that is turned on.
function enableMirrorUnits(unitLinksFolder) {
  for (const link of MIRROR_UNIT_LINKS) {
    mkdirSync(dirname(join(unitLinksFolder, link)), { recursive: true });
    writeFileSync(join(unitLinksFolder, link), '');
  }
}

function writeServerSettings(folder, port, keyring, unitVersion) {
  const dpkgStatusFile = join(folder, DPKG_STATUS_FILE);
  writeUnitVersion(dpkgStatusFile, unitVersion);
  const syncRequestFolder = join(folder, 'sync-requests');
  mkdirSync(syncRequestFolder);
  const unitLinksFolder = join(folder, 'systemd-unit-links');
  enableMirrorUnits(unitLinksFolder);
  const sourceFile = join(folder, 'tempestas.sources');
  writeFileSync(
    sourceFile,
    `Types: deb\nURIs: http://127.0.0.1:${port}/release/\nSuites: ./\nSigned-By: ${keyring}\n`,
  );
  const upgradeRequestFolder = join(folder, 'upgrade-requests');
  mkdirSync(upgradeRequestFolder);
  const upgradeStatusFile = join(folder, 'upgrade-status.json');
  writeFileSync(
    upgradeStatusFile,
    JSON.stringify({
      request: 'stand-in-upgrade',
      release: '0.4.0',
      state: 'installed',
      reason: '',
      packages: [],
      updatedAt: '2026-12-22T09:00:00Z',
    }),
  );
  writeFileSync(
    join(folder, 'server-settings.env'),
    [
      `TEMPESTAS_APT_SOURCE_FILE=${sourceFile}`,
      `TEMPESTAS_ARCHIVE_KEYRING=${keyring}`,
      `TEMPESTAS_UPGRADE_STATUS_FILE=${upgradeStatusFile}`,
      `TEMPESTAS_UPGRADE_REQUESTS=${upgradeRequestFolder}`,
      `TEMPESTAS_MIRROR_SYNC_REQUESTS=${syncRequestFolder}`,
      `TEMPESTAS_SYSTEMD_UNIT_LINKS=${unitLinksFolder}`,
      `TEMPESTAS_DPKG_STATUS_FILE=${dpkgStatusFile}`,
      '',
    ].join('\n'),
  );
}

const [folder, portText, ...versions] = process.argv.slice(2);
const hubContracts = process.env['STAND_IN_HUB_CONTRACTS'];
if (!folder || !portText || versions.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-release-source.mjs <folder> <port> <release version>...',
  );
  process.exit(2);
}

mkdirSync(folder, { recursive: true });
const { gnupgHome, keyring } = makeThrowawayKey(folder);
writeServerSettings(
  folder,
  Number(portText),
  keyring,
  process.env['STAND_IN_UPGRADE_UNIT_VERSION'] ??
    toDebianVersion(versions[versions.length - 1]),
);
let servedIndex = 0;
let served = serveRelease(gnupgHome, versions[servedIndex]);

function answerServing(response) {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ serving: versions[servedIndex] }));
}

function serveIndex(index) {
  servedIndex = index;
  served = serveRelease(gnupgHome, versions[servedIndex]);
}

createServer((request, response) => {
  const servedRelease = SERVE_RELEASE_PATH.exec(request.url ?? '')?.[1];
  if (request.method === 'POST' && request.url === NEXT_RELEASE_PATH) {
    serveIndex(Math.min(servedIndex + 1, versions.length - 1));
    answerServing(response);
    return;
  }
  if (request.method === 'POST' && versions.includes(servedRelease)) {
    serveIndex(versions.indexOf(servedRelease));
    answerServing(response);
    return;
  }
  if (request.method === 'POST' && request.url === OLD_UPGRADE_UNIT_PATH) {
    writeUnitVersion(join(folder, DPKG_STATUS_FILE), OLD_UPGRADE_UNIT_VERSION);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ unit: OLD_UPGRADE_UNIT_VERSION }));
    return;
  }
  const body = served.get(request.url ?? '');
  response.writeHead(body === undefined ? 404 : 200);
  response.end(body ?? 'Not found');
}).listen(Number(portText), '127.0.0.1', () => {
  console.log(`Serving tempestas ${versions[servedIndex]} on port ${portText}`);
});
