import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import type { ReleaseStatus } from '@tempestas/domain';
import {
  describeLastUpgrade,
  describeLightsOn,
  describeUpgradeProgress,
  didUpgradeEndBadly,
  findLightsOn,
  isRefusedForOldUnit,
  isUpgradeFinished,
  LEADER_UPGRADE_SUBJECT,
} from '@tempestas/system-upgrade';
import {
  CHECKOUT_BUILD_WORDS,
  PACKAGES_ROLLBACK_ADDRESS,
  ReleaseNotesText,
  describeMirrorOutcome,
  injectUpgradeTracker,
  isSyncAwaited,
  readNotesBody,
} from '@tempestas/upgrade-ui';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { injectLiveDevices } from '../../core/live-devices';
import { RealtimeService } from '../../core/realtime.service';
import {
  FOLLOWER_RESTART_NOTICE,
  LEADER_FAIL_SAFE_WARNING,
  THROUGH_HUB_NOTICE,
  UNIT_FIRST_NOTICE,
  UPGRADE_QUESTION,
  describeReleaseHeadline,
  describeStillRuns,
} from './system-words';

@Component({
  selector: 'temp-system-page',
  imports: [
    DatePipe,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatProgressBarModule,
    ReleaseNotesText,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (release(); as release) {
      <mat-card appearance="outlined" class="release-card">
        <mat-card-header>
          <mat-card-title>Release</mat-card-title>
          <mat-card-subtitle
            >This controller runs
            <strong class="running">{{
              release.runningVersion ?? checkoutBuildWords
            }}</strong></mat-card-subtitle
          >
        </mat-card-header>
        <mat-card-content>
          <p class="headline" [class.headline--problem]="release.sourceProblem">
            {{ describeReleaseHeadline(release) }}
          </p>

          @if (release.available; as available) {
            <section class="notes" aria-label="Release notes">
              <h3 class="notes__title">
                tempestas {{ available.version }}
                <span class="notes__signed"
                  >signed {{ available.signedAt | date: 'MMM d, HH:mm' }}</span
                >
              </h3>
              @if (available.notes; as notes) {
                <temp-release-notes-text
                  class="notes__text"
                  [notes]="readNotesBody(notes, available.version)"
                />
              } @else {
                <p class="quiet">The mirror kept no notes for this release.</p>
              }
            </section>
          }

          @if (progress(); as progress) {
            <div
              class="progress"
              role="status"
              [class.progress--bad]="didUpgradeEndBadly(progress)"
            >
              <p class="progress__words">
                {{ describeUpgradeProgress(progress) }}
              </p>
              @if (!isUpgradeFinished(progress)) {
                <mat-progress-bar mode="indeterminate" />
              } @else if (didUpgradeEndBadly(progress)) {
                <p class="still-runs">
                  {{ describeStillRuns(release.runningVersion) }}
                </p>
              }
            </div>
          } @else if (release.lastUpgrade; as lastUpgrade) {
            @let words = describeLastUpgrade(lastUpgrade);
            <div
              class="last"
              [class.last--bad]="words.reason !== null || isRefusedForOldUnit()"
            >
              <p class="last__headline">
                Last upgrade,
                {{ lastUpgrade.updatedAt | date: 'MMM d, HH:mm' }}:
                {{ words.headline }}
              </p>
              @if (words.reason; as reason) {
                <p class="last__reason">{{ reason }}</p>
                <p class="still-runs">
                  {{ describeStillRuns(release.runningVersion) }}
                </p>
              }
            </div>
          }

          @if (isThroughHub()) {
            <p class="quiet" role="note">{{ throughHubNotice }}</p>
          } @else if (offeredRelease(); as offered) {
            <p class="caution" role="note">{{ restartNotice() }}</p>
            @if (isUnitFirst()) {
              <p class="unit-first" role="note">{{ unitFirstNotice }}</p>
            }
            @if (isConfirming()) {
              <p class="question">
                Upgrade this controller to {{ offered }} now?
                {{ upgradeQuestion }}
              </p>
            }
            <div class="actions">
              <button
                mat-flat-button
                [disabled]="isSending() || lightsOnReason() !== null"
                (click)="
                  isConfirming() ? upgrade(offered) : isConfirming.set(true)
                "
              >
                @if (isRefusedForOldUnit()) {
                  Upgrade the upgrade unit, then {{ offered }}
                } @else {
                  Upgrade to {{ offered }}
                }
              </button>
              @if (isConfirming()) {
                <button mat-button (click)="isConfirming.set(false)">
                  Cancel
                </button>
              }
            </div>
            @if (lightsOnReason(); as reason) {
              <p class="blocked" role="note">{{ reason }}</p>
            }
          }

          <p class="links">
            After the server, each agent is offered its new version on the
            <a routerLink="/nodes">Hardware page</a>. A failed upgrade leaves
            what was installed. Going back to an older release is done by hand,
            since the server’s migrations must be reverted first:
            <a [href]="rollbackAddress" target="_blank" rel="noopener"
              >the steps in Packages</a
            >.
          </p>
        </mat-card-content>
      </mat-card>

      <mat-card appearance="outlined" class="mirror-card">
        <mat-card-header>
          <mat-card-title>Mirror</mat-card-title>
          <mat-card-subtitle
            >Where this controller’s apt reads releases</mat-card-subtitle
          >
        </mat-card-header>
        <mat-card-content>
          @if (release.mirrorSync; as sync) {
            <p [class.last--bad]="sync.outcome !== 'synced'">
              {{ describeMirrorOutcome(sync) }}
              {{ sync.attemptedAt | date: 'MMM d, HH:mm' }}: {{ sync.message }}
            </p>
            <p class="quiet">
              @if (sync.lastSyncedAt; as lastSyncedAt) {
                Last synced {{ lastSyncedAt | date: 'MMM d, HH:mm' }}.
              } @else {
                It has never synced.
              }
            </p>
          } @else {
            <p class="quiet">The mirror has recorded no sync.</p>
          }
          @if (!isThroughHub()) {
            <div class="actions">
              <button
                mat-stroked-button
                [disabled]="isSyncAwaited()"
                (click)="syncNow()"
              >
                Sync now
              </button>
            </div>
            @if (isSyncAwaited()) {
              <p class="quiet" role="status">
                Asked the mirror to sync; waiting for it to finish.
              </p>
            }
          }
        </mat-card-content>
      </mat-card>
    } @else {
      <mat-card appearance="outlined">
        <mat-card-content>
          <p class="quiet" role="status">
            Waiting for the server to say what this controller runs and what its
            apt source offers.
          </p>
        </mat-card-content>
      </mat-card>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    mat-card {
      margin-bottom: 1rem;
      max-width: 46rem;
    }
    .running {
      font-weight: 600;
    }
    .headline {
      margin: 0 0 0.75rem;
      font-size: 1.05rem;
    }
    .headline--problem,
    .last--bad,
    .progress--bad {
      color: var(--mat-sys-error);
    }
    .notes {
      margin: 0 0 1rem;
      padding: 0.75rem;
      border-radius: 0.5rem;
      background: var(--mat-sys-surface-container);
    }
    .notes__title {
      margin: 0 0 0.25rem;
      font-size: 1rem;
    }
    .notes__signed {
      font-weight: normal;
      font-size: 0.85rem;
      opacity: 0.75;
    }
    .notes__text {
      margin: 0;
    }
    .unit-first {
      margin: 0 0 0.5rem;
    }
    .progress {
      margin: 0 0 0.75rem;
    }
    .progress__words {
      margin: 0 0 0.5rem;
      font-weight: 600;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0.25rem 0 0.5rem;
    }
    .caution {
      margin: 0 0 0.5rem;
      color: var(--temp-gauge-orange);
    }
    .blocked,
    .quiet {
      margin: 0.25rem 0 0;
      font-size: 0.85rem;
      opacity: 0.75;
    }
    .last {
      margin: 0 0 0.75rem;
    }
    .last p,
    .still-runs {
      margin: 0 0 0.25rem;
    }
    .last__reason {
      font-family: monospace;
      font-size: 0.85rem;
    }
    .question {
      margin: 0 0 0.5rem;
      font-weight: 600;
    }
    .links {
      margin: 1rem 0 0;
      font-size: 0.85rem;
    }
  `,
})
export class SystemPage {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly hub = inject(HubContextService);
  private readonly liveDevices = injectLiveDevices();
  private readonly tracker = injectUpgradeTracker({
    release: computed(() => this.realtime.status()?.release),
    isConnected: this.realtime.connected,
    subject: signal(LEADER_UPGRADE_SUBJECT),
  });

  protected readonly checkoutBuildWords = CHECKOUT_BUILD_WORDS;
  protected readonly throughHubNotice = THROUGH_HUB_NOTICE;
  protected readonly rollbackAddress = PACKAGES_ROLLBACK_ADDRESS;
  protected readonly describeReleaseHeadline = describeReleaseHeadline;
  protected readonly describeMirrorOutcome = describeMirrorOutcome;
  protected readonly describeLastUpgrade = describeLastUpgrade;
  protected readonly describeStillRuns = describeStillRuns;
  protected readonly readNotesBody = readNotesBody;
  protected readonly upgradeQuestion = UPGRADE_QUESTION;
  protected readonly unitFirstNotice = UNIT_FIRST_NOTICE;
  protected readonly describeUpgradeProgress = describeUpgradeProgress;
  protected readonly isUpgradeFinished = isUpgradeFinished;
  protected readonly didUpgradeEndBadly = didUpgradeEndBadly;

  protected readonly isConfirming = signal(false);
  protected readonly isSending = signal(false);
  private readonly syncRequestedAt = signal<number | null>(null);

  protected readonly release = computed<ReleaseStatus | null>(
    () => this.realtime.status()?.release ?? null,
  );
  protected readonly progress = this.tracker.progress;
  protected readonly isThroughHub = computed(() => this.hub.context() !== null);

  // Hidden while an upgrade runs, so its progress is not under a button that would start another.
  protected readonly offeredRelease = computed(() => {
    const release = this.release();
    const progress = this.progress();
    if (progress && !isUpgradeFinished(progress)) return null;
    return release?.isNewerAvailable
      ? (release.available?.version ?? null)
      : null;
  });

  // The refusal of a unit older than release requests, seen live or left in status.json, which the unit step gets past.
  protected readonly isRefusedForOldUnit = computed(() => {
    const progress = this.progress();
    if (progress) return progress.isRefusedForOldUnit;
    const lastUpgrade = this.release()?.lastUpgrade;
    return lastUpgrade ? isRefusedForOldUnit(lastUpgrade) : false;
  });

  protected readonly isUnitFirst = computed(
    () =>
      this.isRefusedForOldUnit() ||
      this.release()?.upgradeUnit?.predatesReleaseRequests === true,
  );

  protected readonly lightsOnReason = computed(() => {
    const lightsOn = findLightsOn(this.liveDevices.devices());
    return lightsOn.length > 0 ? describeLightsOn(lightsOn) : null;
  });

  protected readonly restartNotice = computed(() =>
    this.realtime.status()?.isLeading === false
      ? FOLLOWER_RESTART_NOTICE
      : LEADER_FAIL_SAFE_WARNING,
  );

  protected readonly isSyncAwaited = computed(() =>
    isSyncAwaited(this.syncRequestedAt(), this.release()?.mirrorSync ?? null),
  );

  protected upgrade(release: string): void {
    const runningVersion = this.release()?.runningVersion ?? null;
    const request = this.isRefusedForOldUnit()
      ? { release, shouldUpgradeUnitFirst: true }
      : { release };
    this.isSending.set(true);
    this.api.requestUpgrade(request).subscribe({
      next: (accepted) => {
        this.isSending.set(false);
        this.isConfirming.set(false);
        this.tracker.start(accepted, runningVersion);
      },
      error: () => this.isSending.set(false),
    });
  }

  protected syncNow(): void {
    this.api.requestSyncNow().subscribe({
      next: (accepted) =>
        this.syncRequestedAt.set(Date.parse(accepted.requestedAt)),
      error: () => undefined,
    });
  }
}
