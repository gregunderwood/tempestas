import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import {
  ReleaseStatusKeeper,
  TICK_MILLISECONDS,
  describeUpgradeUnit,
  type InstalledVersionReader,
  type PendingUpgradeReader,
  type ReleaseSourceReader,
  type UpgradeOutcomeReader,
} from '@tempestas/machine-upgrade';
import type { ReleaseStatus, UnitFirstUpgrade } from '@tempestas/domain';
import { Clock } from '../common/clock';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SystemSettings } from './system-settings';

export const SYSTEM_CLOCK = Symbol('SYSTEM_CLOCK');
export const RELEASE_SOURCE_READER = Symbol('RELEASE_SOURCE_READER');
export const UPGRADE_OUTCOME_READER = Symbol('UPGRADE_OUTCOME_READER');
export const PENDING_UPGRADE_READER = Symbol('PENDING_UPGRADE_READER');
export const UPGRADE_UNIT_READER = Symbol('UPGRADE_UNIT_READER');

/** What this machine runs and what its apt source offers, read in the background and pushed with the system status. */
@Injectable()
export class SystemStatusService implements OnModuleInit {
  private readonly logger = new Logger(SystemStatusService.name);
  private readonly keeper: ReleaseStatusKeeper<ReleaseStatus>;
  private unitVersion: string | null = null;
  private unitFirstUpgrade: UnitFirstUpgrade | null = null;

  constructor(
    settings: SystemSettings,
    realtime: RealtimeGateway,
    @Inject(SYSTEM_CLOCK) clock: Clock,
    @Inject(RELEASE_SOURCE_READER)
    readReleaseSource: ReleaseSourceReader,
    @Inject(UPGRADE_OUTCOME_READER)
    readUpgradeOutcome: UpgradeOutcomeReader,
    @Inject(PENDING_UPGRADE_READER)
    readPendingUpgrade: PendingUpgradeReader,
    @Inject(UPGRADE_UNIT_READER)
    private readonly readUnitVersion: InstalledVersionReader,
  ) {
    this.keeper = new ReleaseStatusKeeper<ReleaseStatus>({
      running: settings,
      findNow: () => clock.now(),
      readReleaseSource,
      readUpgradeOutcome,
      readPendingUpgrade,
      readMore: () => this.readUnit(),
      compose: (kept) => ({
        ...kept,
        upgradeUnit: describeUpgradeUnit(this.unitVersion),
        unitFirstUpgrade: this.unitFirstUpgrade,
      }),
      publish: (status) => realtime.publishReleaseStatus(status),
      warn: (message) => this.logger.warn(message),
    });
  }

  // Not awaited, so a missing or slow source never holds up the server's start.
  onModuleInit(): void {
    void this.refresh();
  }

  @Interval(TICK_MILLISECONDS)
  refresh(): Promise<void> {
    return this.keeper.refresh();
  }

  /** Reads the source every tick until the mirror records a sync that started after this. */
  noteSyncRequested(requestedAt: Date): void {
    this.keeper.noteSyncRequested(requestedAt);
  }

  /** Kept in memory: a server restarted between the two steps leaves the unit upgraded, and the next press asks for the release. */
  noteUnitFirstUpgrade(upgrade: UnitFirstUpgrade | null): void {
    this.unitFirstUpgrade = upgrade;
  }

  findUnitFirstUpgrade(): UnitFirstUpgrade | null {
    return this.unitFirstUpgrade;
  }

  findReleaseStatus(): ReleaseStatus | null {
    return this.keeper.findStatus();
  }

  private async readUnit(): Promise<void> {
    this.forgetUnitFirstUpgradeOnceReleaseNamed();
    this.unitVersion = await this.readUnitVersion().catch(() => null);
  }

  // Forgotten only in step with the outcome that names the release request, so no status carries neither.
  private forgetUnitFirstUpgradeOnceReleaseNamed(): void {
    const unitFirst = this.unitFirstUpgrade;
    if (
      unitFirst?.isReleaseRequested &&
      this.keeper.lastUpgrade?.request === unitFirst.request
    ) {
      this.unitFirstUpgrade = null;
    }
  }
}
