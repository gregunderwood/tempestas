import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readReleaseSource,
  type ReleaseSourceSettings,
} from './release-source';
import { verifyWithGpgv } from './signature';

const SOURCE_FILE = '/etc/apt/sources.list.d/tempestas.sources';
const MIRROR_ROOT = 'http://127.0.0.1:8642/';
const SOURCE_URI = `${MIRROR_ROOT}release/`;
const SOURCE_TEXT = `# Written by the tempestas install, which never rewrites it.
Types: deb
URIs: ${SOURCE_URI}
Suites: ./
Signed-By: /usr/share/keyrings/tempestas-archive-keyring.gpg
`;
const SIGNED_ON = 'Tue, 22 Dec 2026 15:00:00 UTC';

interface IndexEntry {
  name: string;
  version: string;
  architecture: string;
  tag: string;
  hubContract?: string;
}

const RUNNING_RELEASE: IndexEntry[] = [
  {
    name: 'tempestas-server',
    version: '0.4.0',
    architecture: 'arm64',
    tag: 'v0.4.0',
  },
  {
    name: 'tempestas-server',
    version: '0.4.0',
    architecture: 'amd64',
    tag: 'v0.4.0',
  },
  {
    name: 'tempestas-agent',
    version: '1.6.1',
    architecture: 'all',
    tag: 'v0.4.0',
  },
];

const NEXT_RELEASE: IndexEntry[] = [
  ...RUNNING_RELEASE,
  {
    name: 'tempestas-server',
    version: '0.5.0',
    architecture: 'arm64',
    tag: 'v0.5.0',
  },
  {
    name: 'tempestas-server',
    version: '0.5.0',
    architecture: 'amd64',
    tag: 'v0.5.0',
  },
  {
    name: 'tempestas-mirror',
    version: '0.5.0',
    architecture: 'all',
    tag: 'v0.5.0',
  },
];

const SYNCED = {
  outcome: 'synced',
  message: 'Serving v0.5.0: 6 packages, each checked against its signed index.',
  attemptedAt: '2026-12-22T16:00:00Z',
  lastSyncedAt: '2026-12-22T16:00:00Z',
};

const FAILED = {
  outcome: 'failed',
  message:
    'Could not download https://api.github.com/repos/gregunderwood/tempestas/releases: no route to host',
  attemptedAt: '2026-12-22T20:00:00Z',
  lastSyncedAt: '2026-12-22T16:00:00Z',
};

let keysFolder: string;
let releaseKeyring: string;

function runGpg(
  gnupgHome: string,
  gpgArguments: string[],
  input?: string,
): Buffer {
  return execFileSync('gpg', ['--batch', '--quiet', ...gpgArguments], {
    env: { ...process.env, GNUPGHOME: gnupgHome },
    input,
  });
}

function makeKey(name: string): string {
  const gnupgHome = join(keysFolder, name);
  execFileSync('mkdir', ['-m', '0700', gnupgHome]);
  runGpg(gnupgHome, [
    '--passphrase',
    '',
    '--quick-generate-key',
    `${name} <${name}@tempestas.invalid>`,
    'ed25519',
    'sign',
    'never',
  ]);
  return gnupgHome;
}

function exportKeyring(gnupgHome: string): string {
  const keyring = join(keysFolder, 'keyring.gpg');
  writeFileSync(keyring, runGpg(gnupgHome, ['--export']));
  return keyring;
}

let releaseKeyHome: string;
let otherKeyHome: string;

beforeAll(() => {
  keysFolder = mkdtempSync(join(tmpdir(), 'release-source-keys-'));
  releaseKeyHome = makeKey('release');
  otherKeyHome = makeKey('other');
  releaseKeyring = exportKeyring(releaseKeyHome);
});

afterAll(() => {
  rmSync(keysFolder, { recursive: true, force: true });
});

function composePackages(entries: IndexEntry[]): string {
  return entries
    .map(
      (entry) =>
        `Package: ${entry.name}\nVersion: ${entry.version}\nArchitecture: ${entry.architecture}\n` +
        `Filename: pool/${entry.tag}/${entry.name}_${entry.version}_${entry.architecture}.deb\n` +
        (entry.hubContract
          ? `X-Tempestas-Hub-Contract: ${entry.hubContract}\n`
          : '') +
        `Size: 1024\nSHA256: ${'0'.repeat(64)}\n`,
    )
    .join('\n');
}

function composeRelease(packagesText: string): string {
  const packagesBytes = Buffer.from(packagesText);
  const sha256 = createHash('sha256').update(packagesBytes).digest('hex');
  return `Origin: tempestas\nLabel: tempestas\nDate: ${SIGNED_ON}\nArchitectures: all amd64 arm64\nSHA256:\n ${sha256} ${packagesBytes.length} Packages\n`;
}

function clearsign(gnupgHome: string, text: string): string {
  return runGpg(gnupgHome, ['--clearsign'], text).toString('utf8');
}

interface ServedMirror {
  entries?: IndexEntry[];
  packagesText?: string;
  signingKeyHome?: string;
  syncRecord?: object | null;
  releaseNotes?: object | null;
  isDown?: boolean;
}

function serveMirror(mirror: ServedMirror): typeof fetch {
  const packagesText = composePackages(mirror.entries ?? NEXT_RELEASE);
  const files = new Map<string, string>([
    [
      `${SOURCE_URI}InRelease`,
      clearsign(
        mirror.signingKeyHome ?? releaseKeyHome,
        composeRelease(packagesText),
      ),
    ],
    [`${SOURCE_URI}Packages`, mirror.packagesText ?? packagesText],
  ]);
  if (mirror.syncRecord !== null) {
    files.set(
      `${MIRROR_ROOT}sync-status.json`,
      JSON.stringify(mirror.syncRecord ?? SYNCED),
    );
  }
  if (mirror.releaseNotes !== null) {
    files.set(
      `${MIRROR_ROOT}release-notes.json`,
      JSON.stringify(
        mirror.releaseNotes ?? {
          tag: 'v0.5.0',
          notes: 'Heaters now say why they are on.',
          publishedAt: '2026-12-22T15:00:00Z',
        },
      ),
    );
  }
  return (async (url: string | URL | Request) => {
    if (mirror.isDown) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: new Error('connect ECONNREFUSED 127.0.0.1:8642'),
      });
    }
    const body = files.get(String(url));
    return body === undefined
      ? new Response('Not found', { status: 404 })
      : new Response(body);
  }) as typeof fetch;
}

function settingsFor(
  mirror: ServedMirror,
  sourceText: string | null = SOURCE_TEXT,
): ReleaseSourceSettings {
  return {
    sourceFile: SOURCE_FILE,
    architecture: 'arm64',
    verifySignature: verifyWithGpgv(releaseKeyring),
    fetch: serveMirror(mirror),
    readSourceFile: async () => {
      if (sourceText === null) {
        throw new Error('ENOENT');
      }
      return sourceText;
    },
  };
}

describe('readReleaseSource', () => {
  it('offers the newest release the signed index lists, with the versions apt would install here', async () => {
    const reading = await readReleaseSource(settingsFor({}));

    expect(reading.problem).toBeNull();
    expect(reading.sourceUri).toBe(SOURCE_URI);
    expect(reading.available).toEqual({
      version: '0.5.0',
      signedAt: '2026-12-22T15:00:00.000Z',
      notes: 'Heaters now say why they are on.',
      packages: [
        { name: 'tempestas-agent', version: '1.6.1' },
        { name: 'tempestas-mirror', version: '0.5.0' },
        { name: 'tempestas-server', version: '0.5.0' },
      ],
      hubContractRange: null,
    });
  });

  it('reads the contracts the newest release’s hub serves, not an earlier one’s', async () => {
    const hub = { name: 'tempestas-hub', architecture: 'arm64' };
    const reading = await readReleaseSource(
      settingsFor({
        entries: [
          { ...hub, version: '0.4.0', tag: 'v0.4.0', hubContract: '1.0-1.0' },
          { ...hub, version: '0.5.0', tag: 'v0.5.0', hubContract: '1.1-1.2' },
        ],
      }),
    );

    expect(reading.available?.hubContractRange).toEqual({
      major: 1,
      oldestMinor: 1,
      newestMinor: 2,
    });
  });

  it('offers the same release the machine runs when the source has nothing newer', async () => {
    const reading = await readReleaseSource(
      settingsFor({ entries: RUNNING_RELEASE, releaseNotes: null }),
    );

    expect(reading.available?.version).toBe('0.4.0');
    expect(reading.available?.packages).toContainEqual({
      name: 'tempestas-server',
      version: '0.4.0',
    });
  });

  it('carries the mirror sync record beside the release', async () => {
    const reading = await readReleaseSource(settingsFor({}));

    expect(reading.mirrorSync).toEqual(SYNCED);
  });

  // The failure that matters most: a mirror stalled since its last good sync still serves a valid index.
  it('reports a mirror whose last sync failed as failed, with when it last synced, beside what it still serves', async () => {
    const reading = await readReleaseSource(
      settingsFor({ syncRecord: FAILED }),
    );

    expect(reading.available?.version).toBe('0.5.0');
    expect(reading.mirrorSync).toEqual(FAILED);
  });

  it('gives no notes when the mirror kept another release’s', async () => {
    const reading = await readReleaseSource(
      settingsFor({
        releaseNotes: {
          tag: 'v0.4.0',
          notes: 'Older notes',
          publishedAt: null,
        },
      }),
    );

    expect(reading.available?.notes).toBeNull();
  });

  it('says so when the machine has no tempestas apt source', async () => {
    const reading = await readReleaseSource(settingsFor({}, null));

    expect(reading).toEqual({
      sourceUri: null,
      available: null,
      problem: `this machine has no tempestas apt source at ${SOURCE_FILE}.`,
      mirrorSync: null,
    });
  });

  it('says why when the mirror does not answer', async () => {
    const reading = await readReleaseSource(settingsFor({ isDown: true }));

    expect(reading.available).toBeNull();
    expect(reading.problem).toBe(
      `could not reach ${SOURCE_URI}InRelease: fetch failed: connect ECONNREFUSED 127.0.0.1:8642`,
    );
    expect(reading.mirrorSync).toBeNull();
  });

  it('refuses an index signed by another key', async () => {
    const reading = await readReleaseSource(
      settingsFor({ signingKeyHome: otherKeyHome }),
    );

    expect(reading.available).toBeNull();
    expect(reading.problem).toContain(
      'InRelease is not signed by the release key',
    );
  });

  it('refuses a Packages the signed index does not list', async () => {
    const changedPackages = composePackages(NEXT_RELEASE).replace(
      'Version: 0.5.0',
      'Version: 0.5.1',
    );
    const reading = await readReleaseSource(
      settingsFor({ packagesText: changedPackages }),
    );

    expect(reading.available).toBeNull();
    expect(reading.problem).toBe(
      'Packages does not match the hash the signed Release gives for it.',
    );
  });

  it('says so when the index lists no release', async () => {
    const reading = await readReleaseSource(settingsFor({ entries: [] }));

    expect(reading.problem).toBe(
      'the signed Packages lists no tempestas release.',
    );
  });

  it('reads no mirror records beside a source that is not a tempestas mirror', async () => {
    const reading = await readReleaseSource(
      settingsFor(
        {},
        SOURCE_TEXT.replace(SOURCE_URI, 'http://127.0.0.1:8642/elsewhere/'),
      ),
    );

    expect(reading.problem).toContain('answered 404');
    expect(reading.mirrorSync).toBeNull();
  });
});
