import { createHash } from 'node:crypto';
import {
  HUB_STAGED_MARKER,
  LATEST_RELEASE_URL,
  readGithubRelease,
} from './github-release';
import type { SignatureVerifier } from './signature';

const DOWNLOADS =
  'https://github.com/gregunderwood/tempestas/releases/download/v0.6.0/';
const PACKAGES = `Package: tempestas-hub
Version: 0.6.0
Architecture: amd64
Filename: pool/v0.6.0/tempestas-hub_0.6.0_amd64.deb
X-Tempestas-Hub-Contract: 1.1-1.1
`;

const readUnsigned: SignatureVerifier = async (text) => text.toString('utf8');

function composeRelease(packages: string): string {
  const sha256 = createHash('sha256').update(packages).digest('hex');
  return `Date: Sat, 26 Dec 2026 15:00:00 UTC\nSHA256:\n ${sha256} ${Buffer.byteLength(packages)} Packages\n`;
}

interface PublishedStandIn {
  tag?: string;
  assets?: string[];
  answer?: Response;
}

function publish(release: PublishedStandIn = {}): typeof fetch {
  const assets = release.assets ?? ['InRelease', 'Packages', HUB_STAGED_MARKER];
  const files = new Map<string, string>([
    [
      LATEST_RELEASE_URL,
      JSON.stringify({
        tag_name: release.tag ?? 'v0.6.0',
        body: 'The hub updates itself.',
        assets: assets.map((name) => ({
          name,
          browser_download_url: `${DOWNLOADS}${name}`,
        })),
      }),
    ],
    [`${DOWNLOADS}InRelease`, composeRelease(PACKAGES)],
    [`${DOWNLOADS}Packages`, PACKAGES],
  ]);
  return (async (url: string | URL | Request) =>
    release.answer ??
    new Response(files.get(String(url)) ?? 'Not found', {
      status: files.has(String(url)) ? 200 : 404,
    })) as typeof fetch;
}

function readPublished(
  release?: PublishedStandIn,
  verifySignature = readUnsigned,
) {
  return readGithubRelease({
    latestReleaseUrl: LATEST_RELEASE_URL,
    architecture: 'amd64',
    verifySignature,
    fetch: publish(release),
  });
}

describe('readGithubRelease', () => {
  it('offers the published release from its signed index, with its notes', async () => {
    expect(await readPublished()).toEqual({
      available: {
        version: '0.6.0',
        signedAt: '2026-12-26T15:00:00.000Z',
        notes: 'The hub updates itself.',
        packages: [{ name: 'tempestas-hub', version: '0.6.0' }],
        hubContractRange: { major: 1, oldestMinor: 1, newestMinor: 1 },
      },
      isHubStaged: true,
      problem: null,
    });
  });

  it('says a release without the marker is not staged yet', async () => {
    const reading = await readPublished({ assets: ['InRelease', 'Packages'] });

    expect(reading.available?.version).toBe('0.6.0');
    expect(reading.isHubStaged).toBe(false);
  });

  it('refuses a tag GitHub names that the signed index does not', async () => {
    const reading = await readPublished({ tag: 'v9.9.9' });

    expect(reading.available).toBeNull();
    expect(reading.problem).toBe(
      'GitHub names v9.9.9 its latest release, but the signed index in it is for v0.6.0.',
    );
  });

  it('refuses an index the archive key did not sign', async () => {
    const reading = await readPublished({}, async () => {
      throw new Error('InRelease is not signed by the release key');
    });

    expect(reading).toEqual({
      available: null,
      isHubStaged: false,
      problem: 'InRelease is not signed by the release key',
    });
  });

  it('says so when the release has no signed index', async () => {
    const reading = await readPublished({ assets: [] });

    expect(reading.problem).toBe('Release v0.6.0 has no InRelease.');
  });

  it('says so when GitHub refuses or answers with something else', async () => {
    const refused = await readPublished({
      answer: new Response('rate limited', { status: 403 }),
    });
    const unknown = await readPublished({ answer: new Response('[]') });

    expect(refused.problem).toBe(`${LATEST_RELEASE_URL} answered 403.`);
    expect(unknown.problem).toBe(
      `${LATEST_RELEASE_URL} did not answer with a release.`,
    );
  });
});
