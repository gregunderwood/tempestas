import type { UpgradeOutcome, UpgradeState } from '@tempestas/domain';
import { parseObject, readReleaseTagVersion } from '@tempestas/release-source';
import { HUB_PACKAGE } from './hub-package';

const STATES_BY_NUWA_STATE: ReadonlyMap<unknown, UpgradeState> = new Map([
  ['releasing', 'installing'],
  ['released', 'installed'],
  ['rolled-back', 'rolled-back'],
  ['refused', 'refused'],
  ['failed', 'failed'],
]);

/** nuwa names a release by its tag, v0.6.0, where the rest of tempestas says 0.6.0. */
export function toReleaseTag(release: string): string {
  return `v${release}`;
}

/** nuwa's status.json as an upgrade outcome; null when it is not one, or names no release. */
export function parseNuwaStatus(text: string): UpgradeOutcome | null {
  const status = parseObject(text);
  const state = STATES_BY_NUWA_STATE.get(status?.['state']);
  const release = readTag(status?.['requested']);
  const updatedAt = status?.['updatedAt'];
  if (!state || !release || typeof updatedAt !== 'string') {
    return null;
  }
  const reason = status?.['reason'];
  return {
    request: null,
    release,
    package: null,
    version: null,
    state,
    reason: typeof reason === 'string' ? reason : '',
    packages: [
      {
        package: HUB_PACKAGE,
        previousVersion: readTag(status?.['previous']),
        version: release,
        installedVersion: state === 'installed' ? release : null,
      },
    ],
    updatedAt,
  };
}

/** The one line the hub leaves for nuwa, read back while it waits. */
export function readNuwaRequest(text: string): string | null {
  return readTag(text.trim());
}

// A host first set up by a push from CI runs a commit's hash, which is no release's tag.
function readTag(value: unknown): string | null {
  return typeof value === 'string' ? readReleaseTagVersion(value) : null;
}
