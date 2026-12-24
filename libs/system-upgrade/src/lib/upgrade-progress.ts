import type {
  PendingUpgrade,
  ReleaseStatus,
  UpgradeOutcome,
} from '@tempestas/domain';

export type UpgradeProgressState =
  | 'requested'
  | 'installing'
  | 'restarting'
  | 'reconnecting'
  | 'installed'
  | 'refused'
  | 'failed';

/** One release request followed from the press to its outcome, across the server's restart. */
export interface UpgradeProgress {
  state: UpgradeProgressState;
  request: string;
  release: string;
  /** What the box ran when it was asked; null when that was not known. */
  fromVersion: string | null;
  /** What the box runs once installed; null until then. */
  installedVersion: string | null;
  /** The unit's or apt's words for a refused or failed request; empty otherwise. */
  reason: string;
  /** Whether status.json has named this request, so the unit has taken it. */
  isTaken: boolean;
  /** The browser's own time when it began following, so the box's clock never enters the never-taken wait. */
  startedAt: number;
}

export type UpgradeEvent =
  | { kind: 'status'; release: ReleaseStatus; at: number }
  | { kind: 'connection-lost' }
  | { kind: 'connection-back' };

// The path unit starts within a second of the request; minutes without a word means nothing is watching.
export const NEVER_TAKEN_AFTER_MILLISECONDS = 2 * 60_000;
// The unit's own TimeoutStartSec is 30 minutes; an installing older than that was cut off by a power loss.
export const UPGRADE_RUN_LIMIT_MILLISECONDS = 35 * 60_000;

export const NEVER_TAKEN_REASON =
  'The upgrade unit never took the request, so nothing was installed. Check that tempestas-upgrade.path is running on this box.';

const SERVER_PACKAGE = 'tempestas-server';
const FINISHED_STATES: readonly UpgradeProgressState[] = [
  'installed',
  'refused',
  'failed',
];

export function startUpgradeProgress(
  accepted: PendingUpgrade,
  runningVersion: string | null,
  startedAt: number,
): UpgradeProgress {
  return {
    state: 'requested',
    request: accepted.request,
    release: accepted.release,
    fromVersion: runningVersion,
    installedVersion: null,
    reason: '',
    isTaken: false,
    startedAt,
  };
}

/** For a page opened while an upgrade waits or installs: what the server's status already says. */
export function resumeUpgradeProgress(
  release: ReleaseStatus,
  at: number,
): UpgradeProgress | null {
  const pending = release.pendingUpgrade;
  if (pending) {
    return startUpgradeProgress(pending, release.runningVersion, at);
  }
  const outcome = release.lastUpgrade;
  if (!outcome?.release || !release.isUpgradeRunning) {
    return null;
  }
  return {
    state: 'installing',
    request: outcome.request,
    release: outcome.release,
    fromVersion: findServerPackage(outcome)?.previousVersion ?? null,
    installedVersion: null,
    reason: '',
    isTaken: true,
    startedAt: at,
  };
}

export function advanceUpgradeProgress(
  progress: UpgradeProgress,
  event: UpgradeEvent,
): UpgradeProgress {
  if (isUpgradeFinished(progress)) {
    return progress;
  }
  switch (event.kind) {
    case 'connection-lost':
      return { ...progress, state: 'restarting' };
    case 'connection-back':
      return progress.state === 'restarting'
        ? { ...progress, state: 'reconnecting' }
        : progress;
    case 'status':
      return readStatus(progress, event.release, event.at);
  }
}

export function isUpgradeFinished(progress: UpgradeProgress): boolean {
  return FINISHED_STATES.includes(progress.state);
}

/** Installing, and not left behind by a run a power cut stopped; judge it by the box's clock, as the server does. */
export function isUpgradeRunning(
  outcome: UpgradeOutcome | null,
  now: number,
): boolean {
  return (
    outcome?.state === 'installing' &&
    now - Date.parse(outcome.updatedAt) < UPGRADE_RUN_LIMIT_MILLISECONDS
  );
}

export function describeUpgradeProgress(progress: UpgradeProgress): string {
  const release = progress.release;
  switch (progress.state) {
    case 'requested':
      return `Asked for ${release}; waiting for the upgrade unit to take it`;
    case 'installing':
      return `Installing ${release}`;
    case 'restarting':
      return `The server is restarting onto ${release}`;
    case 'reconnecting':
      return 'Reconnecting to the server';
    case 'installed':
      return describeInstalled(progress);
    case 'refused':
      return `The upgrade unit refused ${release}: ${progress.reason}`;
    case 'failed':
      return `Upgrading to ${release} failed: ${progress.reason}`;
  }
}

function readStatus(
  progress: UpgradeProgress,
  release: ReleaseStatus,
  at: number,
): UpgradeProgress {
  const outcome = release.lastUpgrade;
  if (outcome?.request === progress.request) {
    return readOwnOutcome(progress, outcome, release.runningVersion);
  }
  if (progress.isTaken) {
    return { ...progress, state: 'installing' };
  }
  if (at - progress.startedAt >= NEVER_TAKEN_AFTER_MILLISECONDS) {
    return { ...progress, state: 'failed', reason: NEVER_TAKEN_REASON };
  }
  return { ...progress, state: 'requested' };
}

function readOwnOutcome(
  progress: UpgradeProgress,
  outcome: UpgradeOutcome,
  runningVersion: string | null,
): UpgradeProgress {
  const taken = { ...progress, isTaken: true };
  const serverPackage = findServerPackage(outcome);
  switch (outcome.state) {
    case 'installing':
      return { ...taken, state: 'installing' };
    case 'installed':
      return {
        ...taken,
        state: 'installed',
        fromVersion:
          progress.fromVersion ?? serverPackage?.previousVersion ?? null,
        installedVersion:
          runningVersion ?? serverPackage?.installedVersion ?? progress.release,
      };
    case 'refused':
    case 'failed':
      return { ...taken, state: outcome.state, reason: outcome.reason };
  }
}

function findServerPackage(
  outcome: UpgradeOutcome,
): UpgradeOutcome['packages'][number] | undefined {
  return outcome.packages.find(
    (upgraded) => upgraded.package === SERVER_PACKAGE,
  );
}

function describeInstalled(progress: UpgradeProgress): string {
  const installed = `Installed ${progress.installedVersion ?? progress.release}`;
  return progress.fromVersion
    ? `${installed}, was ${progress.fromVersion}`
    : installed;
}
