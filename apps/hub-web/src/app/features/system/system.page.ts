import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import {
  HUB_PAGE_PATHS,
  type HubSystemStatus,
  type HubUpgrader,
} from '@tempestas/domain';
import {
  CONTAINER_HUB_UPGRADE_SUBJECT,
  describeLastUpgrade,
  describeUpgradeProgress,
  didUpgradeEndBadly,
  isUpgradeFinished,
  PACKAGED_HUB_UPGRADE_SUBJECT,
  type UpgradeSubject,
} from '@tempestas/system-upgrade';
import {
  CHECKOUT_BUILD_WORDS,
  describeMirrorOutcome,
  injectUpgradeTracker,
  isSyncAwaited,
  PACKAGES_ROLLBACK_ADDRESS,
  readNotesBody,
  ReleaseNotesText,
} from '@tempestas/upgrade-ui';
import { injectFeedFollower, type FeedNotices } from '../../core/feed-follower';
import { describeProblem } from '../../core/hub-sites.service';
import { HubSystemService } from '../../core/hub-system.service';
import {
  describeReleaseHeadline,
  describeUpgrader,
  UPGRADE_QUESTION,
} from './system-words';

const FEED_NOTICES: FeedNotices = {
  interrupted:
    'This page is not updating while the hub cannot be reached. It carries on once the connection returns.',
  ended:
    'This page stopped updating because your hub session ended. Sign in again to see what the hub runs now.',
};

const UPGRADE_SUBJECTS: Readonly<Record<HubUpgrader, UpgradeSubject>> = {
  'tempestas-upgrade': PACKAGED_HUB_UPGRADE_SUBJECT,
  nuwa: CONTAINER_HUB_UPGRADE_SUBJECT,
};

@Component({
  selector: 'hub-system-page',
  imports: [
    DatePipe,
    MatButtonModule,
    MatCardModule,
    MatProgressBarModule,
    ReleaseNotesText,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header">
      <h1 class="page-title">System</h1>
      <p class="detail">
        What this hub runs, and the release it can move to. Only you, its owner,
        see this page.
      </p>
      <a mat-button [routerLink]="sitesPath">Back to sites</a>
    </header>
    @if (feedNotice(); as notice) {
      <p class="problem" role="alert">{{ notice }}</p>
    }
    @if (release(); as release) {
      <mat-card appearance="outlined" class="panel">
        <mat-card-header>
          <mat-card-title>Release</mat-card-title>
          <mat-card-subtitle
            >This hub runs
            <strong class="running">{{
              release.runningVersion ?? checkoutBuildWords
            }}</strong></mat-card-subtitle
          >
        </mat-card-header>
        <mat-card-content>
          <p class="headline" [class.bad]="release.sourceProblem">
            {{ describeReleaseHeadline(release, upgrader()) }}
          </p>
          @if (progress(); as progress) {
            <div
              class="progress"
              role="status"
              [class.bad]="didUpgradeEndBadly(progress)"
            >
              <p class="progress-words">
                {{ describeUpgradeProgress(progress) }}
              </p>
              @if (!isUpgradeFinished(progress)) {
                <mat-progress-bar
                  mode="indeterminate"
                  aria-label="Upgrade progress"
                />
              } @else if (didUpgradeEndBadly(progress)) {
                <p>{{ stillRuns() }}</p>
              }
            </div>
          } @else if (lastUpgrade(); as last) {
            <div class="last" [class.bad]="last.words.reason !== null">
              <p>
                Last upgrade, {{ last.at | date: 'MMM d, HH:mm' }}:
                {{ last.words.headline }}
              </p>
              @if (last.words.reason; as reason) {
                <p class="reason">{{ reason }}</p>
                <p>{{ stillRuns() }}</p>
              }
            </div>
          }

          @if (offeredRelease(); as offered) {
            @if (blockers().length > 0) {
              <div class="blocked" role="note" aria-label="Why it waits">
                <p>{{ offered }} cannot be installed yet:</p>
                <ul>
                  @for (blocker of blockers(); track blocker) {
                    <li>{{ blocker }}</li>
                  }
                </ul>
                @if (siteCheck(); as check) {
                  <div class="site-check">
                    <button
                      mat-stroked-button
                      type="button"
                      [disabled]="!canCheckSites()"
                      (click)="checkSites()"
                    >
                      {{ isCheckingSites() ? 'Checking…' : 'Check again' }}
                    </button>
                    @if (check.checkedAt; as checkedAt) {
                      <p>
                        Last checked
                        {{ checkedAt | date: 'MMM d, HH:mm:ss' }}
                      </p>
                    }
                  </div>
                }
              </div>
              @if (siteCheckProblem(); as problemText) {
                <p class="problem site-check-problem" role="alert">
                  {{ problemText }}
                </p>
              }
            } @else {
              @if (status()?.caution; as caution) {
                <p class="detail" role="note">{{ caution }}</p>
              }
              @if (isConfirming()) {
                <p class="question">
                  Upgrade this hub to {{ offered }} now? {{ upgradeQuestion }}
                </p>
              }
            }
            <div class="actions">
              <button
                mat-flat-button
                type="button"
                [disabled]="!canUpgrade()"
                (click)="
                  isConfirming() ? upgrade(offered) : isConfirming.set(true)
                "
              >
                Upgrade to {{ offered }}
              </button>
              @if (isConfirming()) {
                <button
                  mat-button
                  type="button"
                  (click)="isConfirming.set(false)"
                >
                  Cancel
                </button>
              }
            </div>
          }
          @if (problem(); as problemText) {
            <p class="problem" role="alert">{{ problemText }}</p>
          }

          @if (release.available; as available) {
            <section class="notes" aria-label="Release notes">
              <h2 class="notes-title">
                tempestas {{ available.version }}
                <span class="signed"
                  >signed {{ available.signedAt | date: 'MMM d, HH:mm' }}</span
                >
              </h2>
              @if (available.notes; as notes) {
                <temp-release-notes-text
                  [notes]="readNotesBody(notes, available.version)"
                />
              } @else {
                <p class="detail">This release came with no notes.</p>
              }
            </section>
          }

          <p class="links">
            {{ describeUpgrader(upgrader()) }}
            @if (isOnMachine()) {
              Going back to an older release is done by hand:
              <a [href]="rollbackAddress" target="_blank" rel="noopener"
                >the steps in Packages</a
              >.
            }
          </p>
        </mat-card-content>
      </mat-card>

      @if (isOnMachine()) {
        <mat-card appearance="outlined" class="panel">
          <mat-card-header>
            <mat-card-title>Mirror</mat-card-title>
            <mat-card-subtitle
              >Where this machine’s apt reads releases</mat-card-subtitle
            >
          </mat-card-header>
          <mat-card-content>
            @if (release.mirrorSync; as sync) {
              <p class="detail" [class.bad]="sync.outcome !== 'synced'">
                {{ describeMirrorOutcome(sync) }}
                {{ sync.attemptedAt | date: 'MMM d, HH:mm' }}:
                {{ sync.message }}
              </p>
            } @else {
              <p class="detail">The mirror has recorded no sync.</p>
            }
            <button
              mat-stroked-button
              type="button"
              [disabled]="isSyncAwaited()"
              (click)="syncNow()"
            >
              Sync now
            </button>
            @if (isSyncAwaited()) {
              <p class="detail" role="status">
                Asked the mirror to sync; waiting for it to finish.
              </p>
            }
            @if (syncProblem(); as problemText) {
              <p class="problem" role="alert">{{ problemText }}</p>
            }
          </mat-card-content>
        </mat-card>
      }
    } @else {
      <p class="detail" role="status">
        Waiting for the hub to read which release it can move to.
      </p>
    }
  `,
  styleUrl: './system.page.scss',
})
export class SystemPage implements OnInit {
  private readonly system = inject(HubSystemService);

  protected readonly sitesPath = HUB_PAGE_PATHS.sites;
  protected readonly checkoutBuildWords = CHECKOUT_BUILD_WORDS;
  protected readonly rollbackAddress = PACKAGES_ROLLBACK_ADDRESS;
  protected readonly upgradeQuestion = UPGRADE_QUESTION;
  protected readonly describeMirrorOutcome = describeMirrorOutcome;
  protected readonly describeReleaseHeadline = describeReleaseHeadline;
  protected readonly describeUpgrader = describeUpgrader;
  protected readonly describeUpgradeProgress = describeUpgradeProgress;
  protected readonly didUpgradeEndBadly = didUpgradeEndBadly;
  protected readonly isUpgradeFinished = isUpgradeFinished;
  protected readonly readNotesBody = readNotesBody;

  protected readonly status = signal<HubSystemStatus | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly syncProblem = signal<string | null>(null);
  protected readonly siteCheckProblem = signal<string | null>(null);
  protected readonly isCheckingSites = signal(false);
  protected readonly isConfirming = signal(false);
  private readonly isSending = signal(false);
  private readonly syncRequestedAt = signal<number | null>(null);
  private readonly feed = injectFeedFollower<HubSystemStatus>(
    FEED_NOTICES,
    (status) => this.status.set(status),
  );

  protected readonly release = computed(() => this.status()?.release ?? null);
  protected readonly blockers = computed(() => this.status()?.blockers ?? []);
  // A hub from before the check existed sends no siteCheck.
  protected readonly siteCheck = computed(
    () => this.status()?.siteCheck ?? null,
  );
  protected readonly canCheckSites = computed(
    () => this.feed.isLive() && !this.isCheckingSites(),
  );
  protected readonly upgrader = computed<HubUpgrader>(
    () => this.status()?.upgrader ?? 'tempestas-upgrade',
  );
  protected readonly isOnMachine = computed(
    () => this.upgrader() === 'tempestas-upgrade',
  );
  private readonly subject = computed(() => UPGRADE_SUBJECTS[this.upgrader()]);
  private readonly tracker = injectUpgradeTracker({
    release: this.release,
    isConnected: this.feed.isLive,
    subject: this.subject,
  });
  protected readonly progress = this.tracker.progress;
  private readonly isUpgradeUnderWay = computed(() => {
    const progress = this.progress();
    return progress !== null && !isUpgradeFinished(progress);
  });

  // A dropped connection is part of the upgrade while one runs, and its progress already says so.
  protected readonly feedNotice = computed(() =>
    this.feed.isInterrupted() && this.isUpgradeUnderWay()
      ? null
      : this.feed.notice(),
  );

  protected readonly offeredRelease = computed(() => {
    const release = this.release();
    return release?.isNewerAvailable && !this.isUpgradeUnderWay()
      ? (release.available?.version ?? null)
      : null;
  });

  protected readonly canUpgrade = computed(
    () =>
      this.feed.isLive() && this.blockers().length === 0 && !this.isSending(),
  );

  protected readonly lastUpgrade = computed(() => {
    const outcome = this.release()?.lastUpgrade;
    return outcome
      ? {
          at: outcome.updatedAt,
          words: describeLastUpgrade(outcome, this.subject()),
        }
      : null;
  });

  protected readonly stillRuns = computed(() => {
    const runningVersion = this.release()?.runningVersion;
    return runningVersion ? `This hub still runs ${runningVersion}.` : null;
  });

  protected readonly isSyncAwaited = computed(() =>
    isSyncAwaited(this.syncRequestedAt(), this.release()?.mirrorSync ?? null),
  );

  ngOnInit(): void {
    this.feed.follow(this.system.watchStatus());
  }

  protected async upgrade(release: string): Promise<void> {
    const runningVersion = this.release()?.runningVersion ?? null;
    this.problem.set(null);
    this.isSending.set(true);
    try {
      const accepted = await this.system.requestUpgrade(release);
      this.tracker.start(accepted, runningVersion);
    } catch (error) {
      this.problem.set(describeProblem(error));
    } finally {
      this.isSending.set(false);
      this.isConfirming.set(false);
    }
  }

  protected async checkSites(): Promise<void> {
    this.siteCheckProblem.set(null);
    this.isCheckingSites.set(true);
    try {
      await this.system.requestSiteCheck();
    } catch (error) {
      this.siteCheckProblem.set(describeProblem(error));
    } finally {
      this.isCheckingSites.set(false);
    }
  }

  protected async syncNow(): Promise<void> {
    this.syncProblem.set(null);
    try {
      const { requestedAt } = await this.system.requestSyncNow();
      this.syncRequestedAt.set(Date.parse(requestedAt));
    } catch (error) {
      this.syncProblem.set(describeProblem(error));
    }
  }
}
