import type { AvailableRelease } from '@tempestas/domain';
import { PACKAGES_FILE, SIGNED_RELEASE_FILE } from './apt-index';
import { parseObject } from './mirror-records';
import type { SignatureVerifier } from './signature';
import { readSignedIndex } from './signed-index';
import {
  SourceProblem,
  describeSourceProblem,
  fetchText,
} from './source-fetch';

/** The project's newest published final release; GitHub leaves drafts and pre-releases out of it. */
export const LATEST_RELEASE_URL =
  'https://api.github.com/repos/gregunderwood/tempestas/releases/latest';

/** Added to a GitHub Release once its hub images are pushed and staged; see tools/mark-hub-staged.sh. */
export const HUB_STAGED_MARKER = 'hub-staged.txt';

export interface GithubReleaseSettings {
  latestReleaseUrl: string;
  architecture: string;
  verifySignature: SignatureVerifier;
  fetch?: typeof fetch;
}

export interface GithubReleaseReading {
  available: AvailableRelease | null;
  /** Whether the release's hub images are staged for the container host. */
  isHubStaged: boolean;
  problem: string | null;
}

interface PublishedRelease {
  tag: string;
  notes: string | null;
  assetUrls: ReadonlyMap<string, string>;
}

/** Reads only, and never throws, as readReleaseSource. */
export async function readGithubRelease(
  settings: GithubReleaseSettings,
): Promise<GithubReleaseReading> {
  const fetchFile = settings.fetch ?? fetch;
  try {
    const published = await readPublishedRelease(settings, fetchFile);
    const { tag, ...signedRelease } = await readSignedIndex({
      signedReleaseUrl: requireAssetUrl(published, SIGNED_RELEASE_FILE),
      packagesUrl: requireAssetUrl(published, PACKAGES_FILE),
      architecture: settings.architecture,
      verifySignature: settings.verifySignature,
      fetchFile,
    });
    requireSignedTag(published.tag, tag);
    return {
      available: { ...signedRelease, notes: published.notes },
      isHubStaged: published.assetUrls.has(HUB_STAGED_MARKER),
      problem: null,
    };
  } catch (error: unknown) {
    return {
      available: null,
      isHubStaged: false,
      problem: describeSourceProblem(error),
    };
  }
}

async function readPublishedRelease(
  settings: GithubReleaseSettings,
  fetchFile: typeof fetch,
): Promise<PublishedRelease> {
  const url = settings.latestReleaseUrl;
  const release = parseObject(await fetchText(fetchFile, url));
  if (!release || typeof release['tag_name'] !== 'string') {
    throw new SourceProblem(`${url} did not answer with a release.`);
  }
  return {
    tag: release['tag_name'],
    notes: typeof release['body'] === 'string' ? release['body'] : null,
    assetUrls: readAssetUrls(release['assets']),
  };
}

function readAssetUrls(assets: unknown): Map<string, string> {
  const listed = Array.isArray(assets) ? (assets as unknown[]) : [];
  return new Map(
    listed.flatMap((asset): [string, string][] => {
      const { name, browser_download_url: url } = (asset ?? {}) as Record<
        string,
        unknown
      >;
      return typeof name === 'string' && typeof url === 'string'
        ? [[name, url]]
        : [];
    }),
  );
}

function requireAssetUrl(published: PublishedRelease, name: string): string {
  const url = published.assetUrls.get(name);
  if (!url) {
    throw new SourceProblem(`Release ${published.tag} has no ${name}.`);
  }
  return url;
}

// GitHub's own words are unsigned: the tag it names must be the one the archive key signed.
function requireSignedTag(publishedTag: string, signedTag: string): void {
  if (publishedTag !== signedTag) {
    throw new SourceProblem(
      `GitHub names ${publishedTag} its latest release, but the signed index in it is for ${signedTag}.`,
    );
  }
}
