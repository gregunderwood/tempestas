import { readFile, stat } from 'node:fs/promises';
import type { UpgradeUnit } from '@tempestas/domain';
import { compareDebianVersions, parseStanzas } from '@tempestas/release-source';
import { FIRST_UNIT_WITH_RELEASE_REQUESTS } from '@tempestas/system-upgrade';

export type InstalledVersionReader = () => Promise<string | null>;

// The last word of dpkg's Status; a package removed but not purged keeps its version, as config-files.
const INSTALLED_STATE = 'installed';

/** The package's installed version in dpkg's status; null when dpkg lists it as anything but installed, or not at all. */
export function findInstalledVersion(
  statusText: string,
  packageName: string,
): string | null {
  const entry = parseStanzas(statusText).find(
    (stanza) => stanza.get('Package') === packageName,
  );
  const state = entry?.get('Status')?.split(' ').at(-1);
  if (state !== INSTALLED_STATE) {
    return null;
  }
  return entry?.get('Version') ?? null;
}

/** Reads dpkg's status, which runs to megabytes, only again once dpkg has rewritten it. */
export function createInstalledVersionReader(
  statusFile: string,
  packageName: string,
): InstalledVersionReader {
  let readAtChange: number | null = null;
  let version: string | null = null;
  return async () => {
    const changedAt = (await stat(statusFile)).mtimeMs;
    if (changedAt !== readAtChange) {
      version = findInstalledVersion(
        await readFile(statusFile, 'utf8'),
        packageName,
      );
      readAtChange = changedAt;
    }
    return version;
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
