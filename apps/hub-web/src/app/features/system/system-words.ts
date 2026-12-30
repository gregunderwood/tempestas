import type { HubUpgrader, ReleaseStatus } from '@tempestas/domain';

export const UPGRADE_QUESTION =
  'The hub restarts, so no site opens through it until it is back. This page follows the upgrade through the restart.';

const RELEASE_ORIGINS: Readonly<Record<HubUpgrader, string>> = {
  'tempestas-upgrade': 'this machine’s apt source',
  nuwa: 'GitHub',
};

const UPGRADERS_IN_WORDS: Readonly<Record<HubUpgrader, string>> = {
  'tempestas-upgrade':
    'The upgrade unit on this machine installs the release, with every other tempestas package here.',
  nuwa: 'The hub’s host installs the release, backs the database up first, and puts the old release back if the new one does not come up.',
};

/** The headline over the release card: up to date, one to install, or why nothing can be said. */
export function describeReleaseHeadline(
  release: ReleaseStatus,
  upgrader: HubUpgrader,
): string {
  const origin = RELEASE_ORIGINS[upgrader];
  if (release.sourceProblem) {
    return `Cannot read which release ${origin} offers: ${release.sourceProblem}`;
  }
  if (!release.available) {
    return `No release from ${origin} yet.`;
  }
  if (release.isNewerAvailable) {
    return `${release.available.version} is available.`;
  }
  if (release.runningVersion === null) {
    return `${release.available.version} is the newest release; what this hub runs is not known.`;
  }
  return `This hub is up to date: ${release.available.version} is the newest release.`;
}

export function describeUpgrader(upgrader: HubUpgrader): string {
  return UPGRADERS_IN_WORDS[upgrader];
}
