import type {
  PendingUpgrade,
  ReleaseStatus,
  UpgradeOutcome,
} from '@tempestas/domain';
import {
  compareReleaseVersions,
  type ReleaseSourceReading,
} from '@tempestas/release-source';
import { isUpgradeRunning } from '@tempestas/system-upgrade';
import { describeError } from './request-file';

export type ReleaseSourceReader = () => Promise<ReleaseSourceReading>;
export type UpgradeOutcomeReader = () => Promise<UpgradeOutcome | null>;
export type PendingUpgradeReader = () => Promise<PendingUpgrade | null>;

// Also how soon an upgrade's installing and outcome in status.json reach the page.
export const TICK_MILLISECONDS = 5_000;
export const READ_INTERVAL_MILLISECONDS = 5 * 60_000;
// Long enough for a sync that downloads a whole release over a slow line to finish and be read.
export const SYNC_WAIT_MILLISECONDS = 3 * 60_000;
// The index and its signature are two requests, so a sync between them looks like a mismatch until the next read.
const QUICK_RETRY_LIMIT = 3;

const MILLISECONDS_PER_SECOND = 1000;

/** What every app's release status holds; the leader adds its unit-first upgrade. */
export type KeptReleaseStatus = Omit<
  ReleaseStatus,
  'upgradeUnit' | 'unitFirstUpgrade'
>;

export interface ReleaseStatusKeeperOptions<Status> {
  running: { readonly runningVersion: string | null };
  findNow: () => Date;
  readReleaseSource: ReleaseSourceReader;
  readUpgradeOutcome: UpgradeOutcomeReader;
  readPendingUpgrade: PendingUpgradeReader;
  /** What the app reads beside these on each tick, once the source is read. */
  readMore: () => Promise<void>;
  compose: (kept: KeptReleaseStatus) => Status;
  publish: (status: Status) => void;
  warn: (message: string) => void;
}

/** Reads an app's release source and upgrade status on a tick, and publishes what they say when it changes. */
export class ReleaseStatusKeeper<Status> {
  private reading: ReleaseSourceReading | null = null;
  private readAt: Date | null = null;
  private lastTriedAt: Date | null = null;
  private problemsInARow = 0;
  private latestOutcome: UpgradeOutcome | null = null;
  private pendingUpgrade: PendingUpgrade | null = null;
  private syncRequestedAt: Date | null = null;
  private isReading = false;
  private publishedStatus: string | null = null;
  private loggedProblem: string | null = null;

  constructor(private readonly options: ReleaseStatusKeeperOptions<Status>) {}

  get lastUpgrade(): UpgradeOutcome | null {
    return this.latestOutcome;
  }

  async refresh(): Promise<void> {
    if (this.isReading) {
      return;
    }
    this.isReading = true;
    try {
      await this.readMachine();
      if (this.isSourceReadDue(this.options.findNow())) {
        await this.readSource();
      }
      await this.options.readMore();
      this.publishIfChanged();
    } catch (error: unknown) {
      this.options.warn(
        `Could not refresh the release status: ${describeError(error)}`,
      );
    } finally {
      this.isReading = false;
    }
  }

  /** Reads the source every tick until the mirror records a sync that started after this. */
  noteSyncRequested(requestedAt: Date): void {
    this.syncRequestedAt = requestedAt;
  }

  /** Null until the source has been read once. */
  findStatus(): Status | null {
    const kept = this.findKept();
    return kept && this.options.compose(kept);
  }

  private findKept(): KeptReleaseStatus | null {
    if (!this.reading) {
      return null;
    }
    const { runningVersion } = this.options.running;
    const available = this.reading.available;
    return {
      runningVersion,
      available,
      isNewerAvailable:
        available !== null &&
        runningVersion !== null &&
        (compareReleaseVersions(available.version, runningVersion) ?? 0) > 0,
      sourceProblem: this.reading.problem,
      readAt: this.readAt?.toISOString() ?? null,
      mirrorSync: this.reading.mirrorSync,
      lastUpgrade: this.latestOutcome,
      isUpgradeRunning: isUpgradeRunning(
        this.latestOutcome,
        this.options.findNow().getTime(),
      ),
      pendingUpgrade: this.pendingUpgrade,
    };
  }

  // The live copy is pushed only when it changes, not each time the source is read again.
  private publishIfChanged(): void {
    const kept = this.findKept();
    if (!kept) {
      return;
    }
    const comparable = JSON.stringify(
      this.options.compose({ ...kept, readAt: null }),
    );
    if (comparable === this.publishedStatus) {
      return;
    }
    this.publishedStatus = comparable;
    this.options.publish(this.options.compose(kept));
  }

  private async readMachine(): Promise<void> {
    this.latestOutcome = await this.options
      .readUpgradeOutcome()
      .catch(() => null);
    this.pendingUpgrade = await this.options
      .readPendingUpgrade()
      .catch(() => null);
  }

  private isSourceReadDue(now: Date): boolean {
    return (
      this.lastTriedAt === null ||
      now.getTime() - this.lastTriedAt.getTime() >=
        READ_INTERVAL_MILLISECONDS ||
      this.isAwaitingSync(now) ||
      this.hasQuickRetryLeft()
    );
  }

  private hasQuickRetryLeft(): boolean {
    return this.problemsInARow > 0 && this.problemsInARow <= QUICK_RETRY_LIMIT;
  }

  private isAwaitingSync(now: Date): boolean {
    return (
      this.syncRequestedAt !== null &&
      now.getTime() - this.syncRequestedAt.getTime() < SYNC_WAIT_MILLISECONDS
    );
  }

  private async readSource(): Promise<void> {
    const latest = await this.options.readReleaseSource();
    this.lastTriedAt = this.options.findNow();
    if (this.hasMirrorSyncedSinceRequest(latest)) {
      this.syncRequestedAt = null;
      this.problemsInARow = 0;
    }
    this.problemsInARow = latest.problem ? this.problemsInARow + 1 : 0;
    if (this.shouldKeepEarlierReading()) {
      return;
    }
    this.reading = latest;
    this.readAt = this.lastTriedAt;
    this.logProblemOnce(latest.problem);
  }

  // Kept whole, its sync record included, so the page never pairs a finished sync with the release before it.
  private shouldKeepEarlierReading(): boolean {
    return this.hasQuickRetryLeft() && this.reading?.problem === null;
  }

  // The mirror records whole seconds, so a sync started in the second of the request counts.
  private hasMirrorSyncedSinceRequest(latest: ReleaseSourceReading): boolean {
    const attemptedAt = latest.mirrorSync?.attemptedAt;
    if (!this.syncRequestedAt || !attemptedAt) {
      return false;
    }
    const requestedSecond =
      Math.floor(this.syncRequestedAt.getTime() / MILLISECONDS_PER_SECOND) *
      MILLISECONDS_PER_SECOND;
    return new Date(attemptedAt).getTime() >= requestedSecond;
  }

  // A lasting problem would repeat every read, so it is logged once until it clears.
  private logProblemOnce(problem: string | null): void {
    if (problem && problem !== this.loggedProblem) {
      this.options.warn(`Cannot read which release is available: ${problem}`);
    }
    this.loggedProblem = problem;
  }
}
