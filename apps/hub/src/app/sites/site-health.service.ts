import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { setTimeout as sleep } from 'node:timers/promises';
import { Repository } from 'typeorm';
import { Clock } from '../common/clock';
import { isForeignKeyViolation } from '../common/postgres-errors';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import type { LeaderHealthReading } from './leader-health';
import {
  type LeaderHealthResult,
  requestLeaderHealth,
} from './leader-health-request';
import { SiteEntity, SiteHealthEntity } from './models';

type ChangeListener = () => void;

const RETRY_DELAY_MS = 500;
const MINIMUM_GAP_BETWEEN_CHECKS_MS = 3_000;

const COMPARED_FIELDS = [
  'isReachable',
  'productVersion',
  'hubContract',
  'availableRelease',
  'reportsRelease',
] as const satisfies readonly (keyof SiteHealthEntity)[];

/** Reads every site's /api/health over the tailnet, keeps what each said, and says when any of it, or which sites there are, changed. */
@Injectable()
export class SiteHealthService implements OnModuleDestroy {
  private readonly logger = new Logger(SiteHealthService.name);
  private readonly listeners = new Set<ChangeListener>();
  private timer?: NodeJS.Timeout;
  private roundUnderWay: Promise<void> | null = null;
  private nextRound: Promise<void> | null = null;
  private lastCheck: Promise<void> | null = null;
  private lastCheckEndedAt: Date | null = null;
  private readonly lastFailures = new Map<string, string>();
  private lastReadSiteIds?: ReadonlySet<string>;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    @InjectRepository(SiteEntity)
    private readonly sites: Repository<SiteEntity>,
    @InjectRepository(SiteHealthEntity)
    private readonly health: Repository<SiteHealthEntity>,
    private readonly clock: Clock,
  ) {}

  /** Only the serving hub reads; a shell command that boots the same modules must not reach any leader. */
  startReading(): void {
    if (this.timer) {
      return;
    }
    void this.refreshWhenIdle();
    this.timer = setInterval(
      () => void this.refreshWhenIdle(),
      this.config.siteHealthIntervalMs,
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Asks every site, in a round that begins after this call: rounds never overlap, so no older read lands on a newer one. */
  refreshAll(): Promise<void> {
    this.nextRound ??= this.startRoundAfterTheOneUnderWay();
    return this.nextRound;
  }

  /** For the owner's own check: joins a round under way, and asks no site when the last check it started has only just ended, failing again if that one failed. False when nothing was read. */
  async checkAgain(): Promise<boolean> {
    const round = this.roundUnderWay ?? this.nextRound;
    if (round) {
      await round;
      return true;
    }
    if (this.hasJustChecked()) {
      await this.lastCheck;
      return false;
    }
    try {
      this.lastCheck = this.refreshAll();
      await this.lastCheck;
    } finally {
      this.lastCheckEndedAt = this.clock.now();
    }
    return true;
  }

  // A clock set back must not hold checks off until it catches up.
  private hasJustChecked(): boolean {
    if (!this.lastCheckEndedAt) {
      return false;
    }
    const elapsedMs =
      this.clock.now().getTime() - this.lastCheckEndedAt.getTime();
    return elapsedMs >= 0 && elapsedMs < MINIMUM_GAP_BETWEEN_CHECKS_MS;
  }

  private async startRoundAfterTheOneUnderWay(): Promise<void> {
    await this.roundUnderWay?.catch(() => undefined);
    this.nextRound = null;
    this.roundUnderWay = this.runRound();
    await this.roundUnderWay;
  }

  private async runRound(): Promise<void> {
    try {
      await this.readEverySite();
    } finally {
      this.roundUnderWay = null;
    }
  }

  private async readEverySite(): Promise<void> {
    const [sites, healthBySite] = await Promise.all([
      this.sites.find(),
      this.mapHealthBySite(),
    ]);
    const changes = await Promise.all(
      sites.map((site) => this.refreshSite(site, healthBySite.get(site.id))),
    );
    const siteIds = new Set(sites.map((site) => site.id));
    const hasSiteSetChanged = !isSameSet(siteIds, this.lastReadSiteIds);
    if (hasSiteSetChanged || changes.some((hasChanged) => hasChanged)) {
      this.announceChange();
    }
    this.lastReadSiteIds = siteIds;
  }

  private async refreshWhenIdle(): Promise<void> {
    if (this.roundUnderWay || this.nextRound) {
      return;
    }
    try {
      await this.refreshAll();
    } catch (error) {
      this.logger.warn(`Reading the sites' health failed: ${String(error)}`);
    }
  }

  private async refreshSite(
    site: SiteEntity,
    previous: SiteHealthEntity | undefined,
  ): Promise<boolean> {
    const isKnownUnreachable = previous?.isReachable === false;
    const result = isKnownUnreachable
      ? await this.askLeader(site)
      : await this.askLeaderTwiceAtMost(site);
    const checkedAt = this.clock.now();
    const next = result.isRead
      ? buildReachedHealth(site.id, result.reading, checkedAt)
      : buildUnreachedHealth(site.id, previous, checkedAt);
    const isSiteStillEntered = await this.keepHealth(next);
    this.logNewFailure(site, result);
    return !isSiteStillEntered || hasChanged(previous, next);
  }

  private async askLeaderTwiceAtMost(
    site: SiteEntity,
  ): Promise<LeaderHealthResult> {
    const first = await this.askLeader(site);
    if (first.isRead) {
      return first;
    }
    await sleep(RETRY_DELAY_MS);
    return this.askLeader(site);
  }

  private askLeader(site: SiteEntity): Promise<LeaderHealthResult> {
    return requestLeaderHealth({
      leaderAddress: site.leaderAddress,
      leaderPort: this.config.leaderPort,
      timeoutMs: this.config.siteHealthTimeoutMs,
    });
  }

  // A site stays down for many reads, so its reason is logged once until it changes or the site answers.
  private logNewFailure(site: SiteEntity, result: LeaderHealthResult): void {
    if (result.isRead) {
      this.lastFailures.delete(site.id);
      return;
    }
    if (this.lastFailures.get(site.id) === result.failure) {
      return;
    }
    this.lastFailures.set(site.id, result.failure);
    this.logger.warn(`Cannot reach ${site.slug}: ${result.failure}`);
  }

  /** False when the site was removed while its leader was being read. */
  private async keepHealth(next: SiteHealthEntity): Promise<boolean> {
    try {
      await this.health.upsert(next, ['siteId']);
      return true;
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        return false;
      }
      throw error;
    }
  }

  private async mapHealthBySite(): Promise<Map<string, SiteHealthEntity>> {
    const records = await this.health.find();
    return new Map(records.map((record) => [record.siteId, record]));
  }

  private announceChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        this.logger.error(`A site health listener failed: ${String(error)}`);
      }
    }
  }
}

function buildReachedHealth(
  siteId: string,
  reading: LeaderHealthReading,
  checkedAt: Date,
): SiteHealthEntity {
  return {
    siteId,
    isReachable: true,
    checkedAt,
    lastSeenAt: checkedAt,
    ...reading,
  };
}

// What the site said when last seen stays, so the hub still knows which contract it was on.
function buildUnreachedHealth(
  siteId: string,
  previous: SiteHealthEntity | undefined,
  checkedAt: Date,
): SiteHealthEntity {
  return {
    siteId,
    lastSeenAt: null,
    productVersion: null,
    hubContract: null,
    availableRelease: null,
    reportsRelease: false,
    ...previous,
    isReachable: false,
    checkedAt,
  };
}

function isSameSet(
  current: ReadonlySet<string>,
  previous: ReadonlySet<string> | undefined,
): boolean {
  return (
    previous?.size === current.size &&
    [...current].every((member) => previous.has(member))
  );
}

function hasChanged(
  previous: SiteHealthEntity | undefined,
  next: SiteHealthEntity,
): boolean {
  return (
    !previous ||
    COMPARED_FIELDS.some((field) => previous[field] !== next[field])
  );
}
