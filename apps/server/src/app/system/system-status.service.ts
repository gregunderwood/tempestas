import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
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
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SystemSettings } from './system-settings';

export const SYSTEM_CLOCK = Symbol('SYSTEM_CLOCK');
export const RELEASE_SOURCE_READER = Symbol('RELEASE_SOURCE_READER');
export const UPGRADE_OUTCOME_READER = Symbol('UPGRADE_OUTCOME_READER');
export const PENDING_UPGRADE_READER = Symbol('PENDING_UPGRADE_READER');

export type ReleaseSourceReader = () => Promise<ReleaseSourceReading>;
export type UpgradeOutcomeReader = () => Promise<UpgradeOutcome | null>;
export type PendingUpgradeReader = () => Promise<PendingUpgrade | null>;

// Also how soon an upgrade's installing and outcome in status.json reach the page.
export const TICK_MILLISECONDS = 5_000;
export const READ_INTERVAL_MILLISECONDS = 5 * 60_000;
// Long enough for a sync that downloads a whole release over a slow line to finish and be read.
export const SYNC_WAIT_MILLISECONDS = 3 * 60_000;

/** What this box runs and what its apt source offers, read in the background and pushed with the system status. */
@Injectable()
export class SystemStatusService implements OnModuleInit {
  private readonly logger = new Logger(SystemStatusService.name);
  private reading: ReleaseSourceReading | null = null;
  private readAt: Date | null = null;
  private lastUpgrade: UpgradeOutcome | null = null;
  private pendingUpgrade: PendingUpgrade | null = null;
  private syncRequestedAt: Date | null = null;
  private isReading = false;
  private publishedStatus: string | null = null;
  private loggedProblem: string | null = null;

  constructor(
    private readonly settings: SystemSettings,
    private readonly realtime: RealtimeGateway,
    @Inject(SYSTEM_CLOCK) private readonly clock: Clock,
    @Inject(RELEASE_SOURCE_READER)
    private readonly readReleaseSource: ReleaseSourceReader,
    @Inject(UPGRADE_OUTCOME_READER)
    private readonly readUpgradeOutcome: UpgradeOutcomeReader,
    @Inject(PENDING_UPGRADE_READER)
    private readonly readPendingUpgrade: PendingUpgradeReader,
  ) {}

  // Not awaited, so a missing or slow source never holds up the server's start.
  onModuleInit(): void {
    void this.refresh();
  }

  @Interval(TICK_MILLISECONDS)
  async refresh(): Promise<void> {
    if (this.isReading) {
      return;
    }
    this.isReading = true;
    try {
      this.lastUpgrade = await this.readUpgradeOutcome().catch(() => null);
      this.pendingUpgrade = await this.readPendingUpgrade().catch(() => null);
      if (this.isSourceReadDue(this.clock.now())) {
        await this.readSource();
      }
      this.publishIfChanged();
    } catch (error: unknown) {
      this.logger.warn(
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

  findReleaseStatus(): ReleaseStatus | null {
    if (!this.reading) {
      return null;
    }
    const available = this.reading.available;
    const runningVersion = this.settings.runningVersion;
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
      lastUpgrade: this.lastUpgrade,
      isUpgradeRunning: isUpgradeRunning(
        this.lastUpgrade,
        this.clock.now().getTime(),
      ),
      pendingUpgrade: this.pendingUpgrade,
    };
  }

  private isSourceReadDue(now: Date): boolean {
    return (
      this.readAt === null ||
      now.getTime() - this.readAt.getTime() >= READ_INTERVAL_MILLISECONDS ||
      this.isAwaitingSync(now)
    );
  }

  private isAwaitingSync(now: Date): boolean {
    return (
      this.syncRequestedAt !== null &&
      now.getTime() - this.syncRequestedAt.getTime() < SYNC_WAIT_MILLISECONDS
    );
  }

  private async readSource(): Promise<void> {
    this.reading = await this.readReleaseSource();
    this.readAt = this.clock.now();
    if (this.hasMirrorSyncedSinceRequest()) {
      this.syncRequestedAt = null;
    }
    this.logProblemOnce(this.reading.problem);
  }

  // The mirror records whole seconds, so a sync started in the second of the request counts.
  private hasMirrorSyncedSinceRequest(): boolean {
    const attemptedAt = this.reading?.mirrorSync?.attemptedAt;
    if (!this.syncRequestedAt || !attemptedAt) {
      return false;
    }
    const requestedSecond =
      Math.floor(this.syncRequestedAt.getTime() / 1000) * 1000;
    return new Date(attemptedAt).getTime() >= requestedSecond;
  }

  // The socket's copy is pushed only when it changes, not each time the source is read again.
  private publishIfChanged(): void {
    const status = this.findReleaseStatus();
    if (!status) {
      return;
    }
    const comparable = JSON.stringify({ ...status, readAt: null });
    if (comparable === this.publishedStatus) {
      return;
    }
    this.publishedStatus = comparable;
    this.realtime.publishReleaseStatus(status);
  }

  // A lasting problem would repeat every read, so it is logged once until it clears.
  private logProblemOnce(problem: string | null): void {
    if (problem && problem !== this.loggedProblem) {
      this.logger.warn(`Cannot read which release is available: ${problem}`);
    }
    this.loggedProblem = problem;
  }
}
