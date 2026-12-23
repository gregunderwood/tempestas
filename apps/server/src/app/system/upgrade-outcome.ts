import type { UpgradeOutcome, UpgradeState } from '@tempestas/domain';
import { parseObject } from '@tempestas/release-source';

const UPGRADE_STATES: readonly UpgradeState[] = [
  'installing',
  'installed',
  'refused',
  'failed',
];

/** The upgrade unit's status.json, for a package or a release request; null when it is not one. */
export function parseUpgradeOutcome(text: string): UpgradeOutcome | null {
  const status = parseObject(text);
  if (
    !status ||
    typeof status['request'] !== 'string' ||
    !isUpgradeState(status['state']) ||
    typeof status['updatedAt'] !== 'string'
  ) {
    return null;
  }
  return {
    request: status['request'],
    release: readText(status['release']),
    package: readText(status['package']),
    version: readText(status['version']),
    state: status['state'],
    reason: readText(status['reason']) ?? '',
    updatedAt: status['updatedAt'],
  };
}

function isUpgradeState(value: unknown): value is UpgradeState {
  return UPGRADE_STATES.includes(value as UpgradeState);
}

// The unit writes an empty string for a field a request of the other kind has no use for.
function readText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
