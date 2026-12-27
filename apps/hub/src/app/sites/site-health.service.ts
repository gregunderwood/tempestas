import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Clock } from '../common/clock';
import { isForeignKeyViolation } from '../common/postgres-errors';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { type LeaderHealthReading, readLeaderHealth } from './leader-health';
import { requestLeaderHealth } from './leader-health-request';
import { SiteEntity, SiteHealthEntity } from './models';

type ChangeListener = () => void;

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
  private isRefreshing = false;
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

  async refreshAll(): Promise<void> {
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
    if (this.isRefreshing) {
      return;
    }
    this.isRefreshing = true;
    try {
      await this.refreshAll();
    } catch (error) {
      this.logger.warn(`Reading the sites' health failed: ${String(error)}`);
    } finally {
      this.isRefreshing = false;
    }
  }

  private async refreshSite(
    site: SiteEntity,
    previous: SiteHealthEntity | undefined,
  ): Promise<boolean> {
    const reading = readLeaderHealth(
      await requestLeaderHealth({
        leaderAddress: site.leaderAddress,
        leaderPort: this.config.leaderPort,
        timeoutMs: this.config.siteHealthTimeoutMs,
      }),
    );
    const checkedAt = this.clock.now();
    const next = reading
      ? buildReachedHealth(site.id, reading, checkedAt)
      : buildUnreachedHealth(site.id, previous, checkedAt);
    const isSiteStillEntered = await this.keepHealth(next);
    return !isSiteStillEntered || hasChanged(previous, next);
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
