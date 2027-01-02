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
  refuseUpgradeAsUnavailable,
  TICK_MILLISECONDS,
  type KeptReleaseStatus,
} from '@tempestas/machine-upgrade';
import {
  ApiErrorCode,
  HUB_LIVE_EVENTS,
  type AvailableRelease,
  type HubSystemStatus,
  type PendingUpgrade,
  type SyncNowAccepted,
  type UpgradeAccepted,
  type UpgradeOutcome,
} from '@tempestas/domain';
import {
  isOwnOutcome,
  isUpgradeRunning,
  NEVER_TAKEN_AFTER_MILLISECONDS,
  TAKEN_BACK_AFTER_MILLISECONDS,
} from '@tempestas/system-upgrade';
import { Clock } from '../common/clock';
import { SiteHealthService } from '../sites/site-health.service';
import { SitesFeed, type OwnerTopic } from '../sites/sites-feed';
import { SitesService } from '../sites/sites.service';
import { HubSystemSettings } from './hub-system-settings';
import {
  findSiteBlockers,
  findSiteCheck,
  type GuardedSite,
} from './upgrade-guard';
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
  private acceptedUpgrade: UpgradeAccepted | null = null;
  private takenBackUpgrade: UpgradeOutcome | null = null;
  private refreshUnderWay: Promise<void> | null = null;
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
      readPendingUpgrade: () => this.readPendingUpgrade(),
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
    this.refreshUnderWay ??= this.keeper.refresh().finally(() => {
      this.refreshUnderWay = null;
    });
    return this.refreshUnderWay;
  }

  findStatus(): HubSystemStatus {
    return this.keeper.findStatus() ?? this.describeUnread();
  }

  /** Every site is asked again at the press, so one that dropped off or moved back since the last read still holds the upgrade up. */
  async requestUpgrade(version: string): Promise<UpgradeAccepted> {
    const release = this.requireOffered(version);
    if (release.notReadyReason) {
      throw refuseUpgradeAsUnavailable(release.notReadyReason);
    }
    const [hostRefusal] = (await this.path.readHostReadiness()).refusals;
    if (hostRefusal) {
      throw hostRefusal;
    }
    await this.requireEverySiteServed(release);
    const outcome = await this.path.readUpgradeOutcome().catch(() => null);
    const requestedAt = this.clock.now();
    const accepted: UpgradeAccepted = {
      ...this.path.requestUpgrade(
        release.version,
        this.isUpgradeUnderWay(outcome, requestedAt),
      ),
      requestedAt: requestedAt.toISOString(),
      unitRequest: null,
    };
    this.acceptedUpgrade = accepted;
    this.takenBackUpgrade = null;
    this.logger.log(`The owner asked for ${release.version}`);
    void this.refresh();
    return accepted;
  }

  /** Reads every site now and tells the owner what they said, even when it is only that nothing changed. */
  async checkSites(): Promise<void> {
    const haveSitesBeenRead = await this.siteHealth.checkAgain();
    if (haveSitesBeenRead) {
      await this.refreshFromTheStart();
    }
  }

  // A refresh already under way may have looked at the sites before they were read.
  private async refreshFromTheStart(): Promise<void> {
    await this.refreshUnderWay;
    await this.refresh();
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

  // A request left waiting would install whenever its watcher came back, on a site check long out of date.
  private async readPendingUpgrade(): Promise<PendingUpgrade | null> {
    const pending = await this.path.readPendingUpgrade();
    const now = this.clock.now();
    const leftBy = new Date(now.getTime() - TAKEN_BACK_AFTER_MILLISECONDS);
    if (!pending || !this.path.takeBackRequest(leftBy)) {
      return pending;
    }
    this.acceptedUpgrade = null;
    this.takenBackUpgrade = {
      request: pending.request,
      release: pending.release,
      package: null,
      version: null,
      state: 'failed',
      reason: this.path.takenBackReason,
      packages: [],
      updatedAt: now.toISOString(),
    };
    this.logger.warn(
      `Took back the request for ${pending.release}, which nobody took`,
    );
    return null;
  }

  private describeUnread(): HubSystemStatus {
    return {
      upgrader: this.path.upgrader,
      release: null,
      blockers: [],
      siteCheck: null,
      caution: null,
    };
  }

  // A release shown before the host and the sites are read would look clear to install.
  private composeStatus(kept: KeptReleaseStatus): HubSystemStatus {
    if (!this.surroundings) {
      return this.describeUnread();
    }
    const { host, sites } = this.surroundings;
    const offered = kept.isNewerAvailable ? kept.available : null;
    return {
      upgrader: this.path.upgrader,
      release: {
        ...kept,
        lastUpgrade: findLatest(this.takenBackUpgrade, kept.lastUpgrade),
        upgradeUnit: host.upgradeUnit,
        unitFirstUpgrade: null,
      },
      blockers: offered ? findBlockers(offered, { host, sites }) : [],
      siteCheck: offered ? findSiteCheck(offered, sites) : null,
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

  private isUpgradeUnderWay(
    outcome: UpgradeOutcome | null,
    now: Date,
  ): boolean {
    return (
      isUpgradeRunning(outcome, now.getTime()) ||
      this.isAcceptedUpgradeUnanswered(outcome, now)
    );
  }

  // The installer takes the request a few seconds before it writes that it is installing.
  private isAcceptedUpgradeUnanswered(
    outcome: UpgradeOutcome | null,
    now: Date,
  ): boolean {
    const accepted = this.acceptedUpgrade;
    if (!accepted || (outcome && isOwnOutcome(outcome, accepted))) {
      return false;
    }
    const waitedMilliseconds = now.getTime() - Date.parse(accepted.requestedAt);
    return waitedMilliseconds < NEVER_TAKEN_AFTER_MILLISECONDS;
  }
}

function findBlockers(
  release: AvailableRelease,
  { host, sites }: UpgradeSurroundings,
): string[] {
  return [
    ...host.refusals.map((refusal) => refusal.message),
    ...(release.notReadyReason ? [release.notReadyReason] : []),
    ...findSiteBlockers(release, sites),
  ];
}

function findLatest(
  takenBack: UpgradeOutcome | null,
  recorded: UpgradeOutcome | null,
): UpgradeOutcome | null {
  if (!takenBack || !recorded) {
    return takenBack ?? recorded;
  }
  return Date.parse(recorded.updatedAt) > Date.parse(takenBack.updatedAt)
    ? recorded
    : takenBack;
}
