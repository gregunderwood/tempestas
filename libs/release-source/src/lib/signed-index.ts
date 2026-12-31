import {
  parseHubContract,
  type AvailableRelease,
  type HubContractRange,
  type ReleasePackage,
} from '@tempestas/domain';
import {
  IndexProblem,
  PACKAGES_FILE,
  parseStanzas,
  readReleaseDate,
  requireListedBytes,
  type Stanza,
} from './apt-index';
import { compareDebianVersions } from './debian-version';
import {
  compareReleaseVersions,
  readReleaseTagVersion,
} from './release-version';
import type { SignatureVerifier } from './signature';
import { fetchIndexBytes } from './source-fetch';

const POOL_TAG_PATTERN = /^pool\/(v[^/]+)\/[^/]+\.deb$/;
const ALL_ARCHITECTURES = 'all';
const HUB_CONTRACT_FIELD = 'X-Tempestas-Hub-Contract';

export interface SignedIndexSource {
  signedReleaseUrl: string;
  packagesUrl: string;
  architecture: string;
  verifySignature: SignatureVerifier;
  fetchFile: typeof fetch;
}

/** What the signed index alone says of its newest release; the notes come unsigned, from elsewhere. */
export interface SignedRelease extends Omit<AvailableRelease, 'notes'> {
  tag: string;
}

/** Throws unless the archive key signed the release and it lists exactly the packages file served. */
export async function readSignedIndex(
  source: SignedIndexSource,
): Promise<SignedRelease> {
  const releaseText = await source.verifySignature(
    await fetchIndexBytes(source.fetchFile, source.signedReleaseUrl),
  );
  const packagesBytes = await fetchIndexBytes(
    source.fetchFile,
    source.packagesUrl,
  );
  requireListedBytes(releaseText, PACKAGES_FILE, packagesBytes);

  const entries = parseStanzas(packagesBytes.toString('utf8'));
  const tag = findNewestTag(entries);
  return {
    tag,
    version: readReleaseTagVersion(tag) ?? tag,
    signedAt: readReleaseDate(releaseText).toISOString(),
    packages: chooseNewestPackages(entries, source.architecture),
    hubContractRange: findHubContractRange(entries, tag),
  };
}

function readPoolTag(entry: Stanza): string | null {
  return POOL_TAG_PATTERN.exec(entry.get('Filename') ?? '')?.[1] ?? null;
}

// Of the newest release only: the index keeps earlier releases, whose hubs served other contracts.
function findHubContractRange(
  entries: Stanza[],
  tag: string,
): HubContractRange | null {
  const hubEntry = entries.find(
    (entry) => readPoolTag(entry) === tag && entry.has(HUB_CONTRACT_FIELD),
  );
  return parseHubContractRange(hubEntry?.get(HUB_CONTRACT_FIELD) ?? '');
}

/** The hub package's range as tools/build-hub-deb.sh stamps it, such as `1.0-1.1`. */
export function parseHubContractRange(text: string): HubContractRange | null {
  const [oldestText, newestText, ...others] = text.split('-');
  const oldest = parseHubContract(oldestText);
  const newest = parseHubContract(newestText ?? '');
  if (
    !oldest ||
    !newest ||
    others.length > 0 ||
    oldest.major !== newest.major ||
    oldest.minor > newest.minor
  ) {
    return null;
  }
  return {
    major: oldest.major,
    oldestMinor: oldest.minor,
    newestMinor: newest.minor,
  };
}

function findNewestTag(entries: Stanza[]): string {
  const tags = entries
    .map(readPoolTag)
    .filter(
      (tag): tag is string =>
        tag !== null && readReleaseTagVersion(tag) !== null,
    );
  const newest = tags.reduce<string | null>(
    (newestSoFar, tag) =>
      newestSoFar === null ||
      (compareReleaseVersions(tag, newestSoFar) ?? 0) > 0
        ? tag
        : newestSoFar,
    null,
  );
  if (!newest) {
    throw new IndexProblem('the signed Packages lists no tempestas release.');
  }
  return newest;
}

// What apt would install: each package's highest version for this machine, across the earlier releases the index keeps too.
function chooseNewestPackages(
  entries: Stanza[],
  architecture: string,
): ReleasePackage[] {
  const newestByName = new Map<string, string>();
  for (const entry of entries) {
    const name = entry.get('Package');
    const version = entry.get('Version');
    if (!name || !version || !isForArchitecture(entry, architecture)) {
      continue;
    }
    const chosen = newestByName.get(name);
    if (chosen === undefined || compareDebianVersions(version, chosen) > 0) {
      newestByName.set(name, version);
    }
  }
  return [...newestByName]
    .map(([name, version]) => ({ name, version }))
    .sort((first, second) => first.name.localeCompare(second.name));
}

function isForArchitecture(entry: Stanza, architecture: string): boolean {
  const entryArchitecture = entry.get('Architecture');
  return (
    entryArchitecture === ALL_ARCHITECTURES ||
    entryArchitecture === architecture
  );
}
