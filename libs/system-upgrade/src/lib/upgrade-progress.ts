import type {
  PendingUpgrade,
  ReleaseStatus,
  UnitFirstUpgrade,
  UpgradeOutcome,
} from '@tempestas/domain';
import { UNIT_PREDATES_RELEASE_REQUESTS_REASON } from './release-request';

export type UpgradeProgressState =
  | 'upgrading-unit'
  | 'requested'
  | 'installing'
  | 'restarting'
  | 'reconnecting'
  | 'installed'
  | 'refused'
  | 'failed'
  | 'held';

/** A box whose unit predates release requests goes through the unit step before the release's. */
export type UpgradeStep = 'unit' | 'release';

/** What the server accepted: a release request, and the unit step it left first, if any. */
export interface StartedUpgrade extends PendingUpgrade {
  unitRequest?: string | null;
}

/** One release request followed from the press to its outcome, across the server's restart. */
export interface UpgradeProgress {
  state: UpgradeProgressState;
  step: UpgradeStep;
  request: string;
  /** The unit step's request; null when the release was asked for at once. */
  unitRequest: string | null;
  release: string;
  /** What the box ran when it was asked; null when that was not known. */
  fromVersion: string | null;
  /** What the box runs once installed; null until then. */
  installedVersion: string | null;
  /** The unit's or apt's words for a refused or failed request; empty otherwise. */
  reason: string;
  /** Whether status.json has named this step's request, so the unit has taken it. */
  isTaken: boolean;
  /** Refused by a unit older than release requests, which the unit step gets past. */
  isRefusedForOldUnit: boolean;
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

export const UNIT_FIRST_LOST_REASON =
  'the server restarted before it could ask. Press Upgrade again: the unit now takes the request.';

const SERVER_PACKAGE = 'tempestas-server';
const FINISHED_STATES: readonly UpgradeProgressState[] = [
  'installed',
  'refused',
  'failed',
  'held',
];

export function startUpgradeProgress(
  accepted: StartedUpgrade,
  runningVersion: string | null,
  startedAt: number,
): UpgradeProgress {
  const unitRequest = accepted.unitRequest ?? null;
  return {
    state: unitRequest ? 'upgrading-unit' : 'requested',
    step: unitRequest ? 'unit' : 'release',
    request: accepted.request,
    unitRequest,
    release: accepted.release,
    fromVersion: runningVersion,
    installedVersion: null,
    reason: '',
    isTaken: false,
    isRefusedForOldUnit: false,
    startedAt,
  };
}

/** For a page opened while an upgrade waits or installs: what the server's status already says. */
export function resumeUpgradeProgress(
  release: ReleaseStatus,
  at: number,
): UpgradeProgress | null {
  const unitFirst = release.unitFirstUpgrade ?? null;
  if (unitFirst?.isReleaseRequested) {
    return startReleaseStep(
      startUpgradeProgress(unitFirst, release.runningVersion, at),
      at,
    );
  }
  if (unitFirst && unitFirst.heldReason === null) {
    return {
      ...startUpgradeProgress(unitFirst, release.runningVersion, at),
      isTaken: release.lastUpgrade?.request === unitFirst.unitRequest,
    };
  }
  const pending = release.pendingUpgrade;
  if (pending) {
    return startUpgradeProgress(pending, release.runningVersion, at);
  }
  const outcome = release.lastUpgrade;
  if (!outcome?.release || !release.isUpgradeRunning) {
    return null;
  }
  return {
    ...startUpgradeProgress(
      { request: outcome.request, release: outcome.release },
      findServerPackage(outcome)?.previousVersion ?? null,
      at,
    ),
    state: 'installing',
    isTaken: true,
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

/** A release request refused by a unit older than release requests, which reads `release` as a package name. */
export function isRefusedForOldUnit(outcome: UpgradeOutcome): boolean {
  return (
    outcome.state === 'refused' &&
    outcome.release === null &&
    outcome.package === null &&
    outcome.reason === UNIT_PREDATES_RELEASE_REQUESTS_REASON
  );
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
    case 'upgrading-unit':
      return `Upgrading the upgrade unit first, so it takes the request for ${release}`;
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
      return describeRefusal(progress);
    case 'failed':
      return progress.step === 'unit'
        ? `The upgrade unit could not upgrade itself first, so ${release} was not asked for: ${progress.reason}`
        : `Upgrading to ${release} failed: ${progress.reason}`;
    case 'held':
      return `The upgrade unit was upgraded, but ${release} was not asked for: ${progress.reason}`;
  }
}

function describeRefusal(progress: UpgradeProgress): string {
  const release = progress.release;
  if (progress.isRefusedForOldUnit) {
    return `This box’s upgrade unit is older than release requests, so it refused ${release} and nothing changed. Upgrade the unit first, then the release.`;
  }
  return progress.step === 'unit'
    ? `The upgrade unit refused to upgrade itself first, so ${release} was not asked for: ${progress.reason}`
    : `The upgrade unit refused ${release}: ${progress.reason}`;
}

function readStatus(
  progress: UpgradeProgress,
  release: ReleaseStatus,
  at: number,
): UpgradeProgress {
  const outcome = release.lastUpgrade;
  if (outcome?.request === progress.request) {
    return readOwnOutcome(
      { ...progress, step: 'release' },
      outcome,
      release.runningVersion,
    );
  }
  if (progress.step === 'unit') {
    return readUnitStep(progress, release, at);
  }
  if (progress.isTaken) {
    return { ...progress, state: 'installing' };
  }
  if (isNeverTaken(progress, at)) {
    return { ...progress, state: 'failed', reason: NEVER_TAKEN_REASON };
  }
  return { ...progress, state: 'requested' };
}

// The server leaves the release request once the unit step installs, and the page follows it from there.
function readUnitStep(
  progress: UpgradeProgress,
  release: ReleaseStatus,
  at: number,
): UpgradeProgress {
  const outcome = release.lastUpgrade;
  const unitOutcome =
    outcome?.request === progress.unitRequest ? outcome : null;
  if (unitOutcome?.state === 'refused' || unitOutcome?.state === 'failed') {
    return {
      ...progress,
      isTaken: true,
      state: unitOutcome.state,
      reason: unitOutcome.reason,
    };
  }
  const unitFirst = release.unitFirstUpgrade ?? null;
  const isReleaseRequested =
    release.pendingUpgrade?.request === progress.request ||
    (unitFirst?.request === progress.request && unitFirst.isReleaseRequested);
  if (isReleaseRequested) {
    return startReleaseStep(progress, at);
  }
  if (unitFirst?.request === progress.request) {
    return readWaitingUnitStep(progress, unitFirst, unitOutcome !== null, at);
  }
  if (unitOutcome?.state === 'installed') {
    return { ...progress, state: 'held', reason: UNIT_FIRST_LOST_REASON };
  }
  return readWaitingUnitStep(progress, null, unitOutcome !== null, at);
}

function startReleaseStep(
  progress: UpgradeProgress,
  at: number,
): UpgradeProgress {
  return {
    ...progress,
    step: 'release',
    state: 'requested',
    isTaken: false,
    startedAt: at,
  };
}

function readWaitingUnitStep(
  progress: UpgradeProgress,
  unitFirst: UnitFirstUpgrade | null,
  isUnitStepNamed: boolean,
  at: number,
): UpgradeProgress {
  if (unitFirst?.heldReason) {
    return { ...progress, state: 'held', reason: unitFirst.heldReason };
  }
  const taken = { ...progress, isTaken: progress.isTaken || isUnitStepNamed };
  if (isNeverTaken(taken, at)) {
    return { ...taken, state: 'failed', reason: NEVER_TAKEN_REASON };
  }
  return { ...taken, state: 'upgrading-unit' };
}

function isNeverTaken(progress: UpgradeProgress, at: number): boolean {
  return (
    !progress.isTaken &&
    at - progress.startedAt >= NEVER_TAKEN_AFTER_MILLISECONDS
  );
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
      return {
        ...taken,
        state: 'refused',
        reason: outcome.reason,
        isRefusedForOldUnit: isRefusedForOldUnit(outcome),
      };
    case 'failed':
      return { ...taken, state: 'failed', reason: outcome.reason };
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
