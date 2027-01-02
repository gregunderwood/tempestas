import { readFile } from 'node:fs/promises';
import type { AvailableRelease, MirrorSync } from '@tempestas/domain';
import { findMirrorRoot, readSourceUri } from './apt-source-file';
import { parseMirrorSync, parseReleaseNotes } from './mirror-records';
import { PACKAGES_FILE, SIGNED_RELEASE_FILE } from './apt-index';
import type { SignatureVerifier } from './signature';
import { readSignedIndex } from './signed-index';
import {
  SourceProblem,
  describeSourceProblem,
  fetchOptionalText,
} from './source-fetch';

export interface ReleaseSourceSettings {
  /** The machine's tempestas apt source, such as /etc/apt/sources.list.d/tempestas.sources. */
  sourceFile: string;
  /** dpkg's name for the machine's architecture; packages for `all` count too. */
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

const MIRROR_SYNC_FILE = 'sync-status.json';
const RELEASE_NOTES_FILE = 'release-notes.json';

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
      problem: describeSourceProblem(error),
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
      `this machine has no tempestas apt source at ${settings.sourceFile}.`,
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
  const { tag, ...signedRelease } = await readSignedIndex({
    signedReleaseUrl: `${sourceUri}${SIGNED_RELEASE_FILE}`,
    packagesUrl: `${sourceUri}${PACKAGES_FILE}`,
    architecture: settings.architecture,
    verifySignature: settings.verifySignature,
    fetchFile,
  });
  const notes = await readReleaseNotes(sourceUri, tag, fetchFile);
  return { ...signedRelease, notes };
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

function readTextFile(path: string): Promise<string> {
  return readFile(path, 'utf8');
}
