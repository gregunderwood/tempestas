/** One package of a release, at the version apt would install from the box's source. */
export interface ReleasePackage {
  name: string;
  version: string;
}

/** The newest release the box's tempestas apt source offers, from its signed index. */
export interface AvailableRelease {
  /** The release's tag without its v, such as `0.5.0`. */
  version: string;
  /** When the release's index was signed, from its signed `Date`. */
  signedAt: string;
  /** As GitHub gave them to the mirror, unsigned; null when the mirror kept none for this release. */
  notes: string | null;
  packages: ReleasePackage[];
}

export type MirrorSyncOutcome = 'synced' | 'failed' | 'refused';

/** The last run of the mirror the box's source points at, as the mirror recorded it. */
export interface MirrorSync {
  outcome: MirrorSyncOutcome;
  /** The sync's own words: what it serves, or why it could not. */
  message: string;
  attemptedAt: string;
  /** The last run that worked; null when none has. */
  lastSyncedAt: string | null;
}

export type UpgradeState = 'installing' | 'installed' | 'refused' | 'failed';

/** The last upgrade the root upgrade unit ran, from its status.json. */
export interface UpgradeOutcome {
  request: string;
  /** A release request's version, such as `0.5.0`; null for a single package's. */
  release: string | null;
  /** A single package request's package; null for a release's. */
  package: string | null;
  /** A single package request's version; null for a release's. */
  version: string | null;
  state: UpgradeState;
  /** Empty when nothing went wrong. */
  reason: string;
  updatedAt: string;
}

/** What this box runs, what its apt source offers, and how its mirror and last upgrade went. */
export interface ReleaseStatus {
  /** From tools/describe-product-version.sh at build; null when run from a checkout. */
  runningVersion: string | null;
  /** Null until the source has been read once, or when it could not be. */
  available: AvailableRelease | null;
  /** False whenever either version is unknown. */
  isNewerAvailable: boolean;
  /** Why the source could not be read; null when it was. */
  sourceProblem: string | null;
  readAt: string | null;
  /** Null when the source's mirror has recorded no sync, or the record could not be read. */
  mirrorSync: MirrorSync | null;
  lastUpgrade: UpgradeOutcome | null;
}

export interface SyncNowAccepted {
  requestedAt: string;
}
