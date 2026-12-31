import type {
  PendingUpgrade,
  ReleaseStatus,
  UnitFirstUpgrade,
  UpgradeOutcome,
} from '@tempestas/domain';
import { UNIT_PREDATES_RELEASE_REQUESTS_REASON } from './release-request';
import {
  LEADER_UPGRADE_SUBJECT,
  capitalise,
  type UpgradeSubject,
} from './upgrade-subject';

export type UpgradeProgressState =
  | 'upgrading-unit'
  | 'requested'
  | 'installing'
  | 'restarting'
  | 'reconnecting'
  | 'installed'
  | 'refused'
  | 'failed'
  | 'rolled-back'
  | 'held';

/** A machine whose unit predates release requests goes through the unit step before the release's. */
export type UpgradeStep = 'unit' | 'release';

/** What the server accepted: a release request, and the unit step it left first, if any. */
export interface StartedUpgrade extends PendingUpgrade {
  unitRequest?: string | null;
}

/** One release request followed from the press to its outcome, across the server's restart. */
export interface UpgradeProgress {
  subject: UpgradeSubject;
  state: UpgradeProgressState;
  step: UpgradeStep;
  request: string | null;
  /** The unit step's request; null when the release was asked for at once. */
  unitRequest: string | null;
  release: string;
  /** By the machine's clock; null when the request was found already taken. */
  requestedAt: string | null;
  /** What the machine ran when it was asked; null when that was not known. */
  fromVersion: string | null;
  /** What the machine runs once installed; null until then. */
  installedVersion: string | null;
  /** The unit's or apt's words for a refused or failed request; empty otherwise. */
  reason: string;
  /** Whether status.json has named this step's request, so the unit has taken it. */
  isTaken: boolean;
  /** Refused by a unit older than release requests, which the unit step gets past. */
  isRefusedForOldUnit: boolean;
  /** The browser's own time when it began following, so the machine's clock never enters the never-taken wait. */
  startedAt: number;
}

export type FollowedRequest = Pick<
  UpgradeProgress,
  'request' | 'release' | 'requestedAt'
>;

export type UpgradeEvent =
  | { kind: 'status'; release: ReleaseStatus; at: number }
  | { kind: 'connection-lost' }
  | { kind: 'connection-back' };

// The path unit starts within a second of the request; minutes without a word means nothing is watching.
export const NEVER_TAKEN_AFTER_MILLISECONDS = 2 * 60_000;
// Sooner than the page gives up, so the page hears that a hub took its request back.
export const TAKEN_BACK_AFTER_MILLISECONDS = 90_000;
// The unit's own TimeoutStartSec is 30 minutes; an installing older than that was cut off by a power loss.
export const UPGRADE_RUN_LIMIT_MILLISECONDS = 35 * 60_000;

export const UNIT_FIRST_LOST_REASON =
  'the server restarted before it could ask. Press Upgrade again: the unit now takes the request.';

const MILLISECONDS_PER_SECOND = 1000;
const FINISHED_STATES: readonly UpgradeProgressState[] = [
  'installed',
  'refused',
  'failed',
  'rolled-back',
  'held',
];

export function startUpgradeProgress(
  accepted: StartedUpgrade,
  runningVersion: string | null,
  startedAt: number,
  subject: UpgradeSubject = LEADER_UPGRADE_SUBJECT,
): UpgradeProgress {
  const unitRequest = accepted.unitRequest ?? null;
  return {
    subject,
    state: unitRequest ? 'upgrading-unit' : 'requested',
    step: unitRequest ? 'unit' : 'release',
    request: accepted.request,
    unitRequest,
    release: accepted.release,
    requestedAt: accepted.requestedAt ?? null,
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
  subject: UpgradeSubject = LEADER_UPGRADE_SUBJECT,
): UpgradeProgress | null {
  const unitFirst = release.unitFirstUpgrade ?? null;
  if (unitFirst?.isReleaseRequested) {
    return startReleaseStep(
      startUpgradeProgress(unitFirst, release.runningVersion, at, subject),
      at,
    );
  }
  if (unitFirst && unitFirst.heldReason === null) {
    return {
      ...startUpgradeProgress(unitFirst, release.runningVersion, at, subject),
      isTaken: release.lastUpgrade?.request === unitFirst.unitRequest,
    };
  }
  const pending = release.pendingUpgrade;
  if (pending) {
    return startUpgradeProgress(pending, release.runningVersion, at, subject);
  }
  const outcome = release.lastUpgrade;
  if (!outcome?.release || !release.isUpgradeRunning) {
    return null;
  }
  return {
    ...startUpgradeProgress(
      {
        request: outcome.request,
        release: outcome.release,
        requestedAt: outcome.updatedAt,
      },
      findSubjectPackage(outcome, subject)?.previousVersion ?? null,
      at,
      subject,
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

export function didUpgradeEndBadly(progress: UpgradeProgress): boolean {
  return isUpgradeFinished(progress) && progress.state !== 'installed';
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

/** Installing, and not left behind by a run a power cut stopped; judge it by the machine's clock, as the server does. */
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
  const { release, subject } = progress;
  switch (progress.state) {
    case 'upgrading-unit':
      return `Upgrading the upgrade unit first, so it takes the request for ${release}`;
    case 'requested':
      return `Asked for ${release}; waiting for ${subject.installer} to take it`;
    case 'installing':
      return `Installing ${release}`;
    case 'restarting':
      return `${capitalise(subject.app)} is restarting onto ${release}`;
    case 'reconnecting':
      return `Reconnecting to ${subject.app}`;
    case 'installed':
      return describeInstalled(progress);
    case 'refused':
      return describeRefusal(progress);
    case 'failed':
      return progress.step === 'unit'
        ? `The upgrade unit could not upgrade itself first, so ${release} was not asked for: ${progress.reason}`
        : `Upgrading to ${release} failed: ${progress.reason}`;
    case 'rolled-back':
      return describeRollback(progress);
    case 'held':
      return `The upgrade unit was upgraded, but ${release} was not asked for: ${progress.reason}`;
  }
}

function describeRollback(progress: UpgradeProgress): string {
  const { release, fromVersion, subject, reason } = progress;
  return `${release} did not come up, so ${subject.installer} put ${fromVersion ?? 'the release before it'} back: ${reason}`;
}

function describeRefusal(progress: UpgradeProgress): string {
  const release = progress.release;
  if (progress.isRefusedForOldUnit) {
    return `This machine’s upgrade unit is older than release requests, so it refused ${release} and nothing changed. Upgrade the unit first, then the release.`;
  }
  return progress.step === 'unit'
    ? `The upgrade unit refused to upgrade itself first, so ${release} was not asked for: ${progress.reason}`
    : `${capitalise(progress.subject.installer)} refused ${release}: ${progress.reason}`;
}

function readStatus(
  progress: UpgradeProgress,
  release: ReleaseStatus,
  at: number,
): UpgradeProgress {
  const outcome = release.lastUpgrade;
  if (outcome && isOwnOutcome(outcome, progress)) {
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
    return {
      ...progress,
      state: 'failed',
      reason: progress.subject.neverTakenReason,
    };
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
    return {
      ...taken,
      state: 'failed',
      reason: progress.subject.neverTakenReason,
    };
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
  const subjectPackage = findSubjectPackage(outcome, progress.subject);
  switch (outcome.state) {
    case 'installing':
      return { ...taken, state: 'installing' };
    case 'installed':
      return {
        ...taken,
        state: 'installed',
        fromVersion:
          progress.fromVersion ?? subjectPackage?.previousVersion ?? null,
        installedVersion:
          runningVersion ??
          subjectPackage?.installedVersion ??
          progress.release,
      };
    case 'refused':
      return {
        ...taken,
        state: 'refused',
        reason: outcome.reason,
        isRefusedForOldUnit: isRefusedForOldUnit(outcome),
      };
    case 'failed':
    case 'rolled-back':
      return { ...taken, state: outcome.state, reason: outcome.reason };
  }
}

/** Whether an outcome is this request's; a host that keeps no request id is matched by release, from the request's second on. */
export function isOwnOutcome(
  outcome: UpgradeOutcome,
  asked: FollowedRequest,
): boolean {
  if (outcome.request !== null) {
    return outcome.request === asked.request;
  }
  return (
    outcome.release === asked.release &&
    asked.requestedAt !== null &&
    Date.parse(outcome.updatedAt) >= floorToSecond(asked.requestedAt)
  );
}

function floorToSecond(moment: string): number {
  return (
    Math.floor(Date.parse(moment) / MILLISECONDS_PER_SECOND) *
    MILLISECONDS_PER_SECOND
  );
}

function findSubjectPackage(
  outcome: UpgradeOutcome,
  subject: UpgradeSubject,
): UpgradeOutcome['packages'][number] | undefined {
  return outcome.packages.find(
    (upgraded) => upgraded.package === subject.packageName,
  );
}

function describeInstalled(progress: UpgradeProgress): string {
  const installed = `Installed ${progress.installedVersion ?? progress.release}`;
  return progress.fromVersion
    ? `${installed}, was ${progress.fromVersion}`
    : installed;
}
