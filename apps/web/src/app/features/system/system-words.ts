import type { ReleaseStatus } from '@tempestas/domain';

export const UPGRADE_QUESTION =
  'The server restarts, and this page follows the upgrade through it.';

export const LEADER_FAIL_SAFE_WARNING =
  'This box leads. Its rules stop while the server restarts, and if the restart outlasts a node’s dead-man, that node’s relays go to their fail-safe levels until the server is back. Relays on this box’s own agent go to their fail-safe levels while the agent restarts.';

export const FOLLOWER_RESTART_NOTICE =
  'The server and the agent on this box restart. Relays on this box’s agent go to their fail-safe levels while it restarts.';

export const UNIT_FIRST_NOTICE =
  'This box’s upgrade unit is older than release requests, so the upgrade upgrades the unit first, which restarts nothing, and then installs the release.';

export const THROUGH_HUB_NOTICE =
  'Through the hub this page is read-only. Upgrade from the box’s own dashboard, on its network or over Tailscale.';

/** The headline over the release card: up to date, one to install, or why nothing can be said. */
export function describeReleaseHeadline(release: ReleaseStatus): string {
  if (release.sourceProblem) {
    return `Cannot read which release this box’s apt source offers: ${release.sourceProblem}`;
  }
  if (!release.available) {
    return 'This box’s apt source offers no release yet.';
  }
  if (release.isNewerAvailable) {
    return `${release.available.version} is available.`;
  }
  if (release.runningVersion === null) {
    return `The apt source offers ${release.available.version}; what this box runs is not known.`;
  }
  return `This box is up to date: its apt source offers ${release.available.version}, which it runs.`;
}

export function describeStillRuns(
  runningVersion: string | null,
): string | null {
  return runningVersion ? `This box still runs ${runningVersion}.` : null;
}
