import type {
  MirrorSync,
  ReleaseStatus,
  UpgradeOutcome,
} from '@tempestas/domain';
import { isRefusedForOldUnit } from '@tempestas/system-upgrade';

export const PACKAGES_ROLLBACK_ADDRESS =
  'https://github.com/gregunderwood/tempestas/blob/main/docs/Infrastructure/Packages.md#updating-it';

export const CHECKOUT_BUILD_WORDS = 'not known: a build from a checkout';

export const UPGRADE_QUESTION =
  'The server restarts, and this page follows the upgrade through it.';

export const LEADER_FAIL_SAFE_WARNING =
  'This box leads. Its rules stop while the server restarts, and if the restart outlasts a node’s dead-man, that node’s relays go to their fail-safe levels until the server is back. Relays on this box’s own agent go to their fail-safe levels while the agent restarts.';

export const FOLLOWER_RESTART_NOTICE =
  'The server and the agent on this box restart. Relays on this box’s agent go to their fail-safe levels while it restarts.';

export const UNIT_FIRST_NOTICE =
  'This box’s upgrade unit is older than release requests, so the upgrade upgrades the unit first, which restarts nothing, and then installs the release.';

export const OLD_UNIT_REFUSAL_WORDS =
  'The upgrade unit refused a release request: it is older than release requests, so nothing changed. Upgrade the unit first, then the release.';

export const THROUGH_HUB_NOTICE =
  'Through the hub this page is read-only. Upgrade from the box’s own dashboard, on its network or over Tailscale.';

const MIRROR_OUTCOME_WORDS: Readonly<Record<MirrorSync['outcome'], string>> = {
  synced: 'Synced',
  failed: 'Sync failed',
  refused: 'Sync refused',
};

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

export function describeMirrorOutcome(sync: MirrorSync): string {
  return MIRROR_OUTCOME_WORDS[sync.outcome];
}

/** The last upgrade the unit recorded, in the owner's words, with apt's or the unit's reason on its own. */
export interface LastUpgradeWords {
  headline: string;
  reason: string | null;
}

export function describeLastUpgrade(outcome: UpgradeOutcome): LastUpgradeWords {
  if (isRefusedForOldUnit(outcome)) {
    return { headline: OLD_UNIT_REFUSAL_WORDS, reason: null };
  }
  const target = outcome.release ?? `${outcome.package} ${outcome.version}`;
  switch (outcome.state) {
    case 'installing':
      return { headline: `Installing ${target}.`, reason: null };
    case 'installed':
      return { headline: `Installed ${target}.`, reason: null };
    case 'refused':
      return {
        headline: `The upgrade unit refused ${target}:`,
        reason: outcome.reason,
      };
    case 'failed':
      return {
        headline: `Upgrading to ${target} failed:`,
        reason: outcome.reason,
      };
  }
}

export function describeStillRuns(
  runningVersion: string | null,
): string | null {
  return runningVersion ? `This box still runs ${runningVersion}.` : null;
}

// The notes come as GitHub wrote them, opening with a heading that repeats the release the card already names.
const LEADING_HEADING = /^\s*#{1,6}\s+[^\n]*\n+/;

export function readNotesBody(notes: string, version: string): string {
  const heading = LEADING_HEADING.exec(notes)?.[0];
  return heading?.includes(version) ? notes.slice(heading.length) : notes;
}
