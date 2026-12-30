import type {
  UpgradedPackage,
  UpgradeOutcome,
  UpgradeState,
} from '@tempestas/domain';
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
    packages: readPackages(status['packages']),
    updatedAt: status['updatedAt'],
  };
}

function readPackages(value: unknown): UpgradedPackage[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((upgraded: unknown) => {
    const name = isRecord(upgraded) ? readText(upgraded['package']) : null;
    if (!isRecord(upgraded) || !name) {
      return [];
    }
    return [
      {
        package: name,
        previousVersion: readText(upgraded['previousVersion']),
        version: readText(upgraded['version']),
        installedVersion: readText(upgraded['installedVersion']),
      },
    ];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUpgradeState(value: unknown): value is UpgradeState {
  return UPGRADE_STATES.includes(value as UpgradeState);
}

// The unit writes an empty string for a field a request of the other kind has no use for.
function readText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
