import { readFile } from 'node:fs/promises';
import type {
  AvailableRelease,
  MirrorSync,
  ReleasePackage,
} from '@tempestas/domain';
import {
  IndexProblem,
  PACKAGES_FILE,
  SIGNED_RELEASE_FILE,
  parseStanzas,
  readReleaseDate,
  requireListedBytes,
  type Stanza,
} from './apt-index';
import { findMirrorRoot, readSourceUri } from './apt-source-file';
import { compareDebianVersions } from './debian-version';
import { parseMirrorSync, parseReleaseNotes } from './mirror-records';
import {
  compareReleaseVersions,
  readReleaseTagVersion,
} from './release-version';
import type { SignatureVerifier } from './signature';

export interface ReleaseSourceSettings {
  /** The box's tempestas apt source, such as /etc/apt/sources.list.d/tempestas.sources. */
  sourceFile: string;
  /** dpkg's name for the box's architecture; packages for `all` count too. */
  architecture: string;
  verifySignature: SignatureVerifier;
  fetch?: typeof fetch;
  readSourceFile?: (path: string) => Promise<string>;
}

export interface ReleaseSourceReading {
  sourceUri: string | null;
  available: AvailableRelease | null;
  /** Why the newest release could not be read; null when it was. */
  problem: string | null;
  mirrorSync: MirrorSync | null;
}

const FETCH_TIMEOUT_MILLISECONDS = 10_000;
const INDEX_BYTE_LIMIT = 4 * 1024 * 1024;
const RECORD_BYTE_LIMIT = 256 * 1024;
const MIRROR_SYNC_FILE = 'sync-status.json';
const RELEASE_NOTES_FILE = 'release-notes.json';
const POOL_TAG_PATTERN = /^pool\/(v[^/]+)\/[^/]+\.deb$/;
const ALL_ARCHITECTURES = 'all';

class SourceProblem extends Error {}

/** Reads only: it installs nothing, and never throws, so a caller's loop cannot be held up by a source that fails. */
export async function readReleaseSource(
  settings: ReleaseSourceSettings,
): Promise<ReleaseSourceReading> {
  const fetchFile = settings.fetch ?? fetch;
  let sourceUri: string | null = null;
  try {
    sourceUri = await findSourceUri(settings);
    const [available, mirrorSync] = await Promise.all([
      readAvailableRelease(sourceUri, settings, fetchFile),
      readMirrorSync(sourceUri, fetchFile),
    ]);
    return { sourceUri, available, problem: null, mirrorSync };
  } catch (error: unknown) {
    const mirrorSync = sourceUri
      ? await readMirrorSync(sourceUri, fetchFile).catch(() => null)
      : null;
    return {
      sourceUri,
      available: null,
      problem: describeProblem(error),
      mirrorSync,
    };
  }
}

async function findSourceUri(settings: ReleaseSourceSettings): Promise<string> {
  const readSource = settings.readSourceFile ?? readTextFile;
  let sourceText: string;
  try {
    sourceText = await readSource(settings.sourceFile);
  } catch {
    throw new SourceProblem(
      `this box has no tempestas apt source at ${settings.sourceFile}.`,
    );
  }
  const sourceUri = readSourceUri(sourceText);
  if (!sourceUri) {
    throw new SourceProblem(`${settings.sourceFile} names no deb URI.`);
  }
  return sourceUri;
}

async function readAvailableRelease(
  sourceUri: string,
  settings: ReleaseSourceSettings,
  fetchFile: typeof fetch,
): Promise<AvailableRelease> {
  const signedRelease = await fetchBytes(
    fetchFile,
    `${sourceUri}${SIGNED_RELEASE_FILE}`,
    INDEX_BYTE_LIMIT,
  );
  const releaseText = await settings.verifySignature(signedRelease);
  const packagesBytes = await fetchBytes(
    fetchFile,
    `${sourceUri}${PACKAGES_FILE}`,
    INDEX_BYTE_LIMIT,
  );
  requireListedBytes(releaseText, PACKAGES_FILE, packagesBytes);

  const entries = parseStanzas(packagesBytes.toString('utf8'));
  const tag = findNewestTag(entries);
  const notes = await readReleaseNotes(sourceUri, tag, fetchFile);
  return {
    version: readReleaseTagVersion(tag) ?? tag,
    signedAt: readReleaseDate(releaseText).toISOString(),
    notes,
    packages: chooseNewestPackages(entries, settings.architecture),
  };
}

function findNewestTag(entries: Stanza[]): string {
  const tags = entries
    .map((entry) => POOL_TAG_PATTERN.exec(entry.get('Filename') ?? '')?.[1])
    .filter(
      (tag): tag is string =>
        tag !== undefined && readReleaseTagVersion(tag) !== null,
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

// What apt would install: each package's highest version for this box, across the earlier releases the index keeps too.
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

async function readReleaseNotes(
  sourceUri: string,
  tag: string,
  fetchFile: typeof fetch,
): Promise<string | null> {
  const mirrorRoot = findMirrorRoot(sourceUri);
  if (!mirrorRoot) {
    return null;
  }
  const notesText = await fetchOptionalText(
    fetchFile,
    `${mirrorRoot}${RELEASE_NOTES_FILE}`,
  ).catch(() => null);
  return notesText === null ? null : parseReleaseNotes(notesText, tag);
}

async function readMirrorSync(
  sourceUri: string,
  fetchFile: typeof fetch,
): Promise<MirrorSync | null> {
  const mirrorRoot = findMirrorRoot(sourceUri);
  if (!mirrorRoot) {
    return null;
  }
  const recordText = await fetchOptionalText(
    fetchFile,
    `${mirrorRoot}${MIRROR_SYNC_FILE}`,
  ).catch(() => null);
  return recordText === null ? null : parseMirrorSync(recordText);
}

async function fetchBytes(
  fetchFile: typeof fetch,
  url: string,
  byteLimit: number,
): Promise<Buffer> {
  const response = await requestFile(fetchFile, url);
  if (!response.ok) {
    throw new SourceProblem(`${url} answered ${response.status}.`);
  }
  return readLimitedBody(response, url, byteLimit);
}

async function fetchOptionalText(
  fetchFile: typeof fetch,
  url: string,
): Promise<string | null> {
  const response = await requestFile(fetchFile, url);
  if (!response.ok) {
    return null;
  }
  return (await readLimitedBody(response, url, RECORD_BYTE_LIMIT)).toString(
    'utf8',
  );
}

async function requestFile(
  fetchFile: typeof fetch,
  url: string,
): Promise<Response> {
  try {
    return await fetchFile(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MILLISECONDS),
    });
  } catch (error: unknown) {
    throw new SourceProblem(
      `could not reach ${url}: ${describeProblem(error)}`,
    );
  }
}

// Stopped at the limit, so a source that serves too much cannot fill the server's memory.
async function readLimitedBody(
  response: Response,
  url: string,
  byteLimit: number,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    byteCount += value.length;
    if (byteCount > byteLimit) {
      await reader.cancel();
      throw new SourceProblem(
        `${url} is larger than the ${byteLimit} bytes expected of it.`,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function readTextFile(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

// Node's fetch says only "fetch failed" and keeps the reason, such as ECONNREFUSED, in its cause.
function describeProblem(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const { cause } = error as { cause?: unknown };
  return cause instanceof Error
    ? `${error.message}: ${cause.message}`
    : error.message;
}
