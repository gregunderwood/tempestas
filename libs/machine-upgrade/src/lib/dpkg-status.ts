import { readFile, stat } from 'node:fs/promises';
import type { UpgradeUnit } from '@tempestas/domain';
import { compareDebianVersions, parseStanzas } from '@tempestas/release-source';
import { FIRST_UNIT_WITH_RELEASE_REQUESTS } from '@tempestas/system-upgrade';

export type InstalledVersionReader = () => Promise<string | null>;

// The last word of dpkg's Status; a package removed but not purged keeps its version, as config-files.
const INSTALLED_STATE = 'installed';
const ABSENT_STATES = new Set(['not-installed', 'config-files']);

/** The package's installed version in dpkg's status; null when dpkg lists it as anything but installed, or not at all. */
export function findInstalledVersion(
  statusText: string,
  packageName: string,
): string | null {
  return findInstalledField(statusText, packageName, 'Version');
}

/** One field of an installed package's control file; null when it has none, or as for findInstalledVersion. */
export function findInstalledField(
  statusText: string,
  packageName: string,
  field: string,
): string | null {
  const entry = parseStanzas(statusText).find(
    (stanza) => stanza.get('Package') === packageName,
  );
  const state = entry?.get('Status')?.split(' ').at(-1);
  if (state !== INSTALLED_STATE) {
    return null;
  }
  return entry?.get(field) ?? null;
}

/** Whether any of the package's files may be on the machine: half-installed counts, removed with its settings kept does not. */
export function isPackagePresent(
  statusText: string,
  packageName: string,
): boolean {
  const state = parseStanzas(statusText)
    .find((stanza) => stanza.get('Package') === packageName)
    ?.get('Status')
    ?.split(' ')
    .at(-1);
  return state !== undefined && !ABSENT_STATES.has(state);
}

export function createInstalledVersionReader(
  statusFile: string,
  packageName: string,
): InstalledVersionReader {
  return createDpkgStatusReader(statusFile, (statusText) =>
    findInstalledVersion(statusText, packageName),
  );
}

/** Reads dpkg's status, which runs to megabytes, only again once dpkg has rewritten it. */
export function createDpkgStatusReader<Finding>(
  statusFile: string,
  find: (statusText: string) => Finding,
): () => Promise<Finding> {
  let lastRead: { changedAt: number; finding: Finding } | null = null;
  return async () => {
    const changedAt = (await stat(statusFile)).mtimeMs;
    if (lastRead?.changedAt !== changedAt) {
      lastRead = {
        changedAt,
        finding: find(await readFile(statusFile, 'utf8')),
      };
    }
    return lastRead.finding;
  };
}

export function describeUpgradeUnit(version: string | null): UpgradeUnit {
  return {
    version,
    predatesReleaseRequests:
      version !== null &&
      compareDebianVersions(version, FIRST_UNIT_WITH_RELEASE_REQUESTS) < 0,
  };
}
