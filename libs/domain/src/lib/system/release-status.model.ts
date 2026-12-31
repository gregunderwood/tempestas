import type { HubContractRange } from '../hub/hub-contract';

/** One package of a release, at the version apt would install from the machine's source. */
export interface ReleasePackage {
  name: string;
  version: string;
}

/** The newest release the machine's tempestas apt source offers, from its signed index. */
export interface AvailableRelease {
  /** The release's tag without its v, such as `0.5.0`. */
  version: string;
  /** When the release's index was signed, from its signed `Date`. */
  signedAt: string;
  /** As GitHub gave them to the mirror, unsigned; null when the mirror kept none for this release. */
  notes: string | null;
  packages: ReleasePackage[];
  /** The hub–site contracts the release's hub serves, from its signed package record; null when it does not say. */
  hubContractRange: HubContractRange | null;
  /** Why it cannot be installed yet, though it is published; absent when it can be. */
  notReadyReason?: string;
}

export type MirrorSyncOutcome = 'synced' | 'failed' | 'refused';

/** The last run of the mirror the machine's source points at, as the mirror recorded it. */
export interface MirrorSync {
  outcome: MirrorSyncOutcome;
  /** The sync's own words: what it serves, or why it could not. */
  message: string;
  attemptedAt: string;
  /** The last run that worked; null when none has. */
  lastSyncedAt: string | null;
}

/** Only a hub's container host says `rolled-back`: the release did not come up, so the one before it was put back. */
export type UpgradeState =
  'installing' | 'installed' | 'refused' | 'failed' | 'rolled-back';

/** One package of a release request, as the upgrade unit's status.json lists it. */
export interface UpgradedPackage {
  package: string;
  /** Null for a package the release added. */
  previousVersion: string | null;
  /** The release's version; null until the unit has read the release's versions. */
  version: string | null;
  /** Null while apt has it only part-way. */
  installedVersion: string | null;
}

/** The last upgrade the root upgrade unit ran, from its status.json. */
export interface UpgradeOutcome {
  /** Null from a hub's container host, which knows a request only by its release. */
  request: string | null;
  /** A release request's version, such as `0.5.0`; null for a single package's. */
  release: string | null;
  /** A single package request's package; null for a release's. */
  package: string | null;
  /** A single package request's version; null for a release's. */
  version: string | null;
  state: UpgradeState;
  /** Empty when nothing went wrong. */
  reason: string;
  /** A release request's packages; empty for a single package's. */
  packages: UpgradedPackage[];
  updatedAt: string;
}

/** The machine's tempestas-upgrade, as dpkg's status lists it. */
export interface UpgradeUnit {
  /** Its installed version, such as `0.5.0~rc.1`; null when dpkg's status could not be read or does not list it. */
  version: string | null;
  /** True only for a known version older than release requests; such a unit refuses one as no tempestas package. */
  predatesReleaseRequests: boolean;
}

/** A release the server asks for once the unit, upgraded first by a one-package request, takes release requests. */
export interface UnitFirstUpgrade {
  /** The release request's id, left once the unit step installs. */
  request: string;
  release: string;
  /** The one-package request for tempestas-upgrade left first. */
  unitRequest: string;
  /** The tempestas-upgrade version asked for, from the machine's signed index. */
  unitVersion: string;
  /** Why the server did not go on to ask for the release; null while it waits for the unit step. */
  heldReason: string | null;
  /** The release request is left; kept until status.json names it, so no status reads as the second step lost. */
  isReleaseRequested: boolean;
}

/** A release request the server left that the upgrade unit has not taken yet. */
export interface PendingUpgrade {
  /** Null where a hub's container host takes it, which keeps no request id. */
  request: string | null;
  release: string;
  /** When the request was left; absent where only its words are known. */
  requestedAt?: string;
}

/** What this machine runs, what its apt source offers, and how its mirror and last upgrade went. */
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
  /** Whether lastUpgrade is still installing, judged by the machine's own clock so a browser's never enters it. */
  isUpgradeRunning: boolean;
  /** Null when no release request waits for the upgrade unit. */
  pendingUpgrade: PendingUpgrade | null;
  /** Null from a server older than this field. */
  upgradeUnit: UpgradeUnit | null;
  /** Null when no upgrade goes through the unit first; also from a server older than this field. */
  unitFirstUpgrade: UnitFirstUpgrade | null;
}

export interface SyncNowAccepted {
  requestedAt: string;
}

/** POST /api/system/upgrade: move every tempestas package on the machine to one release. */
export interface UpgradeRequest {
  /** A release version without its v, such as `0.5.0` or `0.5.0-rc.1`. */
  release: string;
  /** Upgrade the unit first even when its version could not be read, as after it refused a release request. */
  shouldUpgradeUnitFirst?: boolean;
}

/** Accepted, not done: the root upgrade unit takes the request and reports in status.json. */
export interface UpgradeAccepted extends PendingUpgrade {
  requestedAt: string;
  /** The one-package request for tempestas-upgrade left before the release's; null when the release was asked for at once. */
  unitRequest: string | null;
}
