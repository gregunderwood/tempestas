import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  HTTP_CONFLICT,
  ReleaseStatusKeeper,
  RequestRefusal,
  TICK_MILLISECONDS,
  type KeptReleaseStatus,
} from '@tempestas/box-upgrade';
import {
  ApiErrorCode,
  HUB_LIVE_EVENTS,
  type AvailableRelease,
  type HubSystemStatus,
  type SyncNowAccepted,
  type UpgradeAccepted,
} from '@tempestas/domain';
import { isUpgradeRunning } from '@tempestas/system-upgrade';
import { Clock } from '../common/clock';
import { SiteHealthService } from '../sites/site-health.service';
import { SitesFeed, type OwnerTopic } from '../sites/sites-feed';
import { SitesService } from '../sites/sites.service';
import { HubSystemSettings } from './hub-system-settings';
import { findSiteBlockers, type GuardedSite } from './upgrade-guard';
import { UpgradePath, type HostReadiness } from './upgrade-path';

/** What besides the release decides whether the hub may move. */
interface UpgradeSurroundings {
  host: HostReadiness;
  sites: GuardedSite[];
}

/** What this hub runs and can move to, told live to its owner, and the one place an upgrade is asked for. */
@Injectable()
export class HubSystemService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HubSystemService.name);
  private readonly keeper: ReleaseStatusKeeper<HubSystemStatus>;
  private readonly ownerTopic: OwnerTopic = {
    event: HUB_LIVE_EVENTS.system,
    read: () => this.findStatus(),
  };
  private surroundings: UpgradeSurroundings | null = null;
  private timer?: NodeJS.Timeout;
  private stopFollowingSites?: () => void;

  constructor(
    settings: HubSystemSettings,
    private readonly path: UpgradePath,
    private readonly sitesService: SitesService,
    private readonly siteHealth: SiteHealthService,
    private readonly feed: SitesFeed,
    private readonly clock: Clock,
  ) {
    this.keeper = new ReleaseStatusKeeper<HubSystemStatus>({
      running: settings,
      findNow: () => clock.now(),
      readReleaseSource: () => path.readReleaseSource(),
      readUpgradeOutcome: () => path.readUpgradeOutcome(),
      readPendingUpgrade: () => path.readPendingUpgrade(),
      readMore: () => this.readSurroundings(),
      compose: (kept) => this.composeStatus(kept),
      publish: () => void feed.pushToOwners(this.ownerTopic),
      warn: (message) => this.logger.warn(message),
    });
  }

  onModuleInit(): void {
    this.feed.addOwnerTopic(this.ownerTopic);
    this.stopFollowingSites = this.siteHealth.onChange(
      () => void this.refresh(),
    );
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.stopFollowingSites?.();
  }

  /** Only the serving hub reads; a shell command that boots the same modules must not. */
  startReading(): void {
    if (this.timer) {
      return;
    }
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), TICK_MILLISECONDS);
  }

  refresh(): Promise<void> {
    return this.keeper.refresh();
  }

  findStatus(): HubSystemStatus {
    return this.keeper.findStatus() ?? this.describeUnread();
  }

  /** Every site is asked again at the press, so one that dropped off or moved back since the last read still holds the upgrade up. */
  async requestUpgrade(version: string): Promise<UpgradeAccepted> {
    const release = this.requireOffered(version);
    const [hostRefusal] = (await this.path.readHostReadiness()).refusals;
    if (hostRefusal) {
      throw hostRefusal;
    }
    await this.requireEverySiteServed(release);
    const isUpgradeInstalling = await this.isUpgradeInstalling();
    const requestedAt = this.clock.now();
    const pending = this.path.requestUpgrade(
      release.version,
      isUpgradeInstalling,
    );
    this.logger.log(`The owner asked for ${release.version}`);
    void this.refresh();
    return {
      ...pending,
      requestedAt: requestedAt.toISOString(),
      unitRequest: null,
    };
  }

  requestSyncNow(): SyncNowAccepted {
    const requestedAt = this.clock.now();
    this.path.requestSync();
    this.keeper.noteSyncRequested(requestedAt);
    return { requestedAt: requestedAt.toISOString() };
  }

  private async readSurroundings(): Promise<void> {
    this.surroundings = {
      host: await this.path.readHostReadiness(),
      sites: await this.sitesService.listReports(),
    };
  }

  private describeUnread(): HubSystemStatus {
    return {
      upgrader: this.path.upgrader,
      release: null,
      blockers: [],
      caution: null,
    };
  }

  // A release shown before the host and the sites are read would look clear to install.
  private composeStatus(kept: KeptReleaseStatus): HubSystemStatus {
    if (!this.surroundings) {
      return this.describeUnread();
    }
    const { host, sites } = this.surroundings;
    return {
      upgrader: this.path.upgrader,
      release: {
        ...kept,
        upgradeUnit: host.upgradeUnit,
        unitFirstUpgrade: null,
      },
      blockers:
        kept.isNewerAvailable && kept.available
          ? findBlockers(kept.available, { host, sites })
          : [],
      caution: host.caution,
    };
  }

  private requireOffered(version: string): AvailableRelease {
    const release = this.keeper.findStatus()?.release;
    if (!release?.available || !release.isNewerAvailable) {
      throw new RequestRefusal(
        ApiErrorCode.UpgradeNotOffered,
        HTTP_CONFLICT,
        `This hub is offered no newer release, so it cannot move to ${version}.`,
      );
    }
    if (release.available.version !== version) {
      throw new RequestRefusal(
        ApiErrorCode.UpgradeNotOffered,
        HTTP_CONFLICT,
        `This hub is offered ${release.available.version}, not ${version}.`,
      );
    }
    return release.available;
  }

  private async requireEverySiteServed(
    release: AvailableRelease,
  ): Promise<void> {
    await this.siteHealth.refreshAll();
    const blockers = findSiteBlockers(
      release,
      await this.sitesService.listReports(),
    );
    if (blockers.length > 0) {
      throw new RequestRefusal(
        ApiErrorCode.UpgradeBlockedBySites,
        HTTP_CONFLICT,
        blockers.join(' '),
      );
    }
  }

  private async isUpgradeInstalling(): Promise<boolean> {
    const outcome = await this.path.readUpgradeOutcome().catch(() => null);
    return isUpgradeRunning(outcome, this.clock.now().getTime());
  }
}

function findBlockers(
  release: AvailableRelease,
  { host, sites }: UpgradeSurroundings,
): string[] {
  return [
    ...host.refusals.map((refusal) => refusal.message),
    ...findSiteBlockers(release, sites),
  ];
}
