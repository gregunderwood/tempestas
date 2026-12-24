// A stand-in for a box's tempestas apt source and its mirror, for a stack with the fake driver.
// Usage: node tools/lib/stand-in-release-source.mjs <folder> <port> <release version>...
// Signs each index with a throwaway key, serves the first release, and moves to the next on POST /stand-in/next-release.
// Writes the apt source, keyring, upgrade status and request folder and Sync now folder the server is pointed at with server-settings.env.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

const NEXT_RELEASE_PATH = '/stand-in/next-release';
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

// Each release moves the server and the mirror; the agent stays at the version the first one carried.
function composePackages(version) {
  const tag = `v${version}`;
  return [
    ...ARCHITECTURES.map((architecture) =>
      describePackage('tempestas-server', version, architecture, tag),
    ),
    describePackage('tempestas-mirror', version, 'all', tag),
    describePackage('tempestas-agent', '1.6.1', 'all', tag),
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

function serveRelease(gnupgHome, version) {
  const packages = composePackages(version);
  const syncedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return new Map([
    ['/release/InRelease', signIndex(gnupgHome, packages)],
    ['/release/Packages', packages],
    [
      '/release-notes.json',
      JSON.stringify({
        tag: `v${version}`,
        notes: `## tempestas ${version}\n\nA stand-in release, signed with a throwaway key.`,
        publishedAt: syncedAt,
      }),
    ],
    [
      '/sync-status.json',
      JSON.stringify({
        outcome: 'synced',
        message: `Serving v${version}: ${ARCHITECTURES.length + 2} packages, each checked against its signed index.`,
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

function writeServerSettings(folder, port, keyring) {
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
      '',
    ].join('\n'),
  );
}

const [folder, portText, ...versions] = process.argv.slice(2);
if (!folder || !portText || versions.length === 0) {
  console.error(
    'Usage: node tools/lib/stand-in-release-source.mjs <folder> <port> <release version>...',
  );
  process.exit(2);
}

mkdirSync(folder, { recursive: true });
const { gnupgHome, keyring } = makeThrowawayKey(folder);
writeServerSettings(folder, Number(portText), keyring);
let servedIndex = 0;
let served = serveRelease(gnupgHome, versions[servedIndex]);

createServer((request, response) => {
  if (request.method === 'POST' && request.url === NEXT_RELEASE_PATH) {
    servedIndex = Math.min(servedIndex + 1, versions.length - 1);
    served = serveRelease(gnupgHome, versions[servedIndex]);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ serving: versions[servedIndex] }));
    return;
  }
  const body = served.get(request.url ?? '');
  response.writeHead(body === undefined ? 404 : 200);
  response.end(body ?? 'Not found');
}).listen(Number(portText), '127.0.0.1', () => {
  console.log(`Serving tempestas ${versions[servedIndex]} on port ${portText}`);
});
