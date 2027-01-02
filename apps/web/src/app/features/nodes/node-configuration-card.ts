import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import {
  NodeConfigurationOutcome,
  isSameConfiguration,
  type Device,
  type Node,
  type NodeConfigurationRequest,
  type NodeConfigurationSend,
} from '@tempestas/domain';
import { listBoardChanges } from './node-board-view';
import {
  describeHoldTimeInForce,
  describeHoldTimeNote,
  describeHoldTimeSend,
  describeSentHoldTime,
  describeUnusedHoldTime,
} from './hold-time-words';
import {
  SEND_OUTCOME_LABELS,
  buildConfigurationRequest,
  describeLineChange,
  describeLineFailsafe,
  describeSensor,
  describeStanding,
  hasSensorChanged,
  describePolarity,
  describeRulesOffHolds,
  describeRunsWhileUnclaimed,
  listLineChanges,
  findRulesOffHolds,
  listRunsWhileUnclaimedNames,
  runsSettingsFromElsewhere,
} from './node-configuration-view';
import { StrandedBootLevels } from './stranded-boot-levels';

interface PendingConfirmation {
  nodeId: string;
  request: NodeConfigurationRequest;
}

export const SHOWN_SEND_COUNT = 5;

@Component({
  selector: 'temp-node-configuration-card',
  imports: [
    DatePipe,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatProgressBarModule,
    StrandedBootLevels,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Configuration</mat-card-title>
        <mat-card-subtitle>{{ standing() }}</mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        @if (!summary().takesConfig) {
          <p class="quiet">
            This agent's sensor and relay lines are set on the agent itself.
          </p>
          @if (holdTimeInForce(); as inForce) {
            <p class="quiet">{{ inForce }}</p>
          }
        } @else {
          @if (summary().settingsProblem; as problem) {
            <p class="problem" role="alert">
              The agent could not apply its saved settings: {{ problem }}
            </p>
          }

          <section class="part">
            <div class="part__head">
              <h3>Sensor</h3>
              @if (!isFollower()) {
                <button mat-button (click)="sensorEditRequested.emit()">
                  Edit sensor
                </button>
              }
            </div>
            <p class="sensor">{{ sensorDescription() }}</p>
          </section>

          <section class="part">
            <h3>Relay lines</h3>
            <ul class="lines">
              @for (line of summary().lines; track line.deviceId) {
                <li
                  class="line"
                  [class.line--undecided]="line.failsafe === null"
                >
                  <span class="line__name">{{ line.deviceName }}</span>
                  <span class="line__facts">
                    BCM {{ line.pin }} · {{ describePolarity(line) }} ·
                    {{ describeLineFailsafe(line) }}
                  </span>
                </li>
              } @empty {
                <li class="quiet">
                  No devices on this agent, so it would claim no lines.
                </li>
              }
            </ul>
          </section>

          <section class="part hold-time">
            <div class="part__head">
              <h3>Hold time</h3>
              @if (canSetHoldTime()) {
                <button mat-button (click)="holdTimeEditRequested.emit()">
                  Set hold time
                </button>
              }
            </div>
            <p class="hold-time__in-force">
              {{
                holdTimeInForce() ??
                  'This agent has not reported how long it holds its relays.'
              }}
            </p>
            @if (holdTimeNote(); as note) {
              <p class="hold-time__note">{{ note }}</p>
            }
          </section>

          @if (isSending()) {
            <p class="progress" role="status">Sending…</p>
            <mat-progress-bar mode="indeterminate" />
          } @else if (isAwaitingAnswer()) {
            <p class="progress" role="status">
              Waiting for {{ node().displayName }} to answer…
            </p>
            <mat-progress-bar mode="indeterminate" />
          } @else if (shownConfirmation()) {
            <div class="confirm">
              <p>Send this to {{ node().displayName }}?</p>
              <ul>
                @if (isSensorChanging()) {
                  <li>Sets the sensor: {{ sensorDescription() }}.</li>
                }
                @for (change of lineChanges(); track change.pin) {
                  <li>{{ describeLineChange(change) }}</li>
                }
                @for (change of boardChanges(); track change) {
                  <li>{{ change }}</li>
                }
                @if (holdTimeSend(); as holdTime) {
                  <li>{{ holdTime }}</li>
                }
              </ul>
              <temp-stranded-boot-levels [node]="node()" />
              @if (unusedHoldTime(); as unused) {
                <p class="caution">{{ unused }}</p>
              }
              @if (isFromElsewhere()) {
                <p class="caution">
                  {{ node().displayName }} runs settings this server did not
                  send, so the levels its lines are held at now are not known
                  here. The lines above come from the pins it says it holds.
                </p>
              }
              @if (runsWhileUnclaimedNames().length > 0) {
                <p class="caution">
                  {{ describeRunsWhileUnclaimed(runsWhileUnclaimedNames()) }}
                </p>
              }
              <p class="caution">
                Applying any change restarts the agent, so every claimed line
                goes to its cut-off state for a few seconds, on or off as
                chosen, and a load it turns off then waits out its on delay
                before the rules can run it again.
                {{ describeRulesOffHolds(rulesOffHolds()) }}
              </p>
              <div class="actions">
                <button mat-flat-button (click)="confirm()">Send</button>
                <button mat-button (click)="confirmation.set(null)">
                  Cancel
                </button>
              </div>
            </div>
          } @else if (!isFollower()) {
            <div class="actions">
              <button mat-flat-button [disabled]="!canSend()" (click)="ask()">
                Send to agent
              </button>
            </div>
          }
          @if (summary().cannotSendBecause; as reason) {
            <p class="blocked">{{ reason }}</p>
          }
          @if (hasUndecidedLine() && !isFollower()) {
            <p class="quiet">
              Set each on the <a routerLink="/devices">devices page</a>.
            </p>
          }
        }

        @if (shownSends().length > 0) {
          <section class="part">
            <h3>Sends</h3>
            <ul class="sends">
              @for (send of shownSends(); track send.id) {
                <li class="send" [class.send--bad]="isBadOutcome(send)">
                  Revision {{ send.revision }}: {{ labelOutcome(send) }},
                  {{ send.answeredAt ?? send.sentAt | date: 'MMM d, HH:mm' }},
                  {{ describeSentHoldTime(send) }}
                  @if (send.reason) {
                    <span class="reason">{{ send.reason }}</span>
                  }
                  @for (refused of send.refusedPins; track refused.pin) {
                    <span class="reason"
                      >BCM {{ refused.pin }}: {{ refused.reason }}</span
                    >
                  }
                </li>
              }
            </ul>
            @if (earlierSendCount() > 0) {
              <p class="quiet">And {{ earlierSendCount() }} earlier.</p>
            }
          </section>
        }
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    :host {
      display: block;
    }
    mat-card {
      margin-bottom: 1rem;
      max-width: 46rem;
    }
    h3 {
      margin: 0;
      font-size: 0.95rem;
      font-weight: 500;
    }
    .part {
      margin-bottom: 0.75rem;
    }
    .part__head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .sensor,
    .hold-time__in-force,
    .hold-time__note {
      margin: 0.25rem 0 0;
    }
    .lines,
    .sends {
      list-style: none;
      margin: 0.25rem 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .line {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0 1rem;
    }
    .line__name {
      font-weight: 500;
    }
    .line__facts {
      font-size: 0.85rem;
      opacity: 0.8;
    }
    .line--undecided .line__facts {
      color: var(--temp-gauge-orange);
      opacity: 1;
    }
    .hold-time__note {
      font-size: 0.85rem;
      opacity: 0.8;
    }
    .confirm ul {
      margin: 0.25rem 0 0.5rem;
      padding-left: 1.25rem;
    }
    .confirm p {
      margin: 0 0 0.5rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0.25rem 0 0.5rem;
    }
    .progress {
      margin: 0 0 0.5rem;
    }
    .caution {
      color: var(--temp-gauge-orange);
    }
    .problem {
      margin: 0 0 0.75rem;
      color: var(--mat-sys-error);
    }
    .blocked,
    .quiet {
      margin: 0.25rem 0 0;
      font-size: 0.85rem;
      opacity: 0.75;
    }
    .send {
      font-size: 0.85rem;
    }
    .send--bad {
      color: var(--mat-sys-error);
    }
    .reason {
      display: block;
      opacity: 0.85;
    }
  `,
})
export class NodeConfigurationCard {
  readonly node = input.required<Node>();
  readonly devices = input<readonly Device[]>([]);
  readonly sends = input<readonly NodeConfigurationSend[]>([]);
  readonly isFollower = input(false);
  readonly isSending = input(false);
  readonly confirmed = output<NodeConfigurationRequest>();
  readonly sensorEditRequested = output<void>();
  readonly holdTimeEditRequested = output<void>();

  protected readonly confirmation = signal<PendingConfirmation | null>(null);

  protected readonly summary = computed(() => this.node().configuration);
  private readonly heldPins = computed(
    () => this.node().capabilities.gpio?.pins ?? [],
  );
  protected readonly standing = computed(() =>
    describeStanding(this.summary()),
  );
  protected readonly sensorDescription = computed(() =>
    describeSensor(this.summary().sensor),
  );
  private readonly request = computed(() =>
    buildConfigurationRequest(this.summary()),
  );
  protected readonly lineChanges = computed(() =>
    listLineChanges(this.summary(), this.heldPins()),
  );
  protected readonly isSensorChanging = computed(() =>
    hasSensorChanged(this.summary()),
  );
  protected readonly canSetHoldTime = computed(
    () => !this.isFollower() && this.summary().deadMan.isSettable,
  );
  protected readonly holdTimeInForce = computed(() =>
    describeHoldTimeInForce(this.summary()),
  );
  protected readonly holdTimeNote = computed(() =>
    // What was chosen is known only on the leader; this controller's copy may differ.
    this.isFollower() ? null : describeHoldTimeNote(this.summary()),
  );
  protected readonly holdTimeSend = computed(() =>
    describeHoldTimeSend(this.summary()),
  );
  protected readonly unusedHoldTime = computed(() =>
    describeUnusedHoldTime(this.summary()),
  );
  protected readonly runsWhileUnclaimedNames = computed(() =>
    listRunsWhileUnclaimedNames(this.summary(), this.node().board),
  );
  protected readonly boardChanges = computed(() =>
    listBoardChanges(this.summary(), this.node().board),
  );
  protected readonly rulesOffHolds = computed(() =>
    findRulesOffHolds(this.summary(), this.devices()),
  );
  protected readonly hasUndecidedLine = computed(() =>
    this.summary().lines.some((line) => line.failsafe === null),
  );
  protected readonly isFromElsewhere = computed(() =>
    runsSettingsFromElsewhere(this.summary(), this.heldPins()),
  );
  protected readonly canSend = computed(
    () => this.summary().cannotSendBecause === null,
  );
  protected readonly isAwaitingAnswer = computed(
    () => this.summary().lastSend?.outcome === NodeConfigurationOutcome.Sent,
  );

  protected readonly shownConfirmation = computed(() => {
    const pending = this.confirmation();
    return pending && this.isStillWhatWasAsked(pending) ? pending : null;
  });

  private readonly allSends = computed(() => {
    const lastSend = this.summary().lastSend;
    if (this.sends().length > 0 || !lastSend) return this.sends();
    return [lastSend];
  });
  protected readonly shownSends = computed(() =>
    this.allSends().slice(0, SHOWN_SEND_COUNT),
  );
  protected readonly earlierSendCount = computed(() =>
    Math.max(0, this.allSends().length - SHOWN_SEND_COUNT),
  );

  protected readonly describeSentHoldTime = describeSentHoldTime;
  protected readonly describeLineChange = describeLineChange;
  protected readonly describeLineFailsafe = describeLineFailsafe;
  protected readonly describePolarity = describePolarity;
  protected readonly describeRunsWhileUnclaimed = describeRunsWhileUnclaimed;
  protected readonly describeRulesOffHolds = describeRulesOffHolds;

  constructor() {
    effect(() => this.dropStaleConfirmation());
  }

  protected ask(): void {
    this.confirmation.set({ nodeId: this.node().id, request: this.request() });
  }

  protected confirm(): void {
    const pending = this.shownConfirmation();
    this.confirmation.set(null);
    if (pending) this.confirmed.emit(pending.request);
  }

  protected labelOutcome(send: NodeConfigurationSend): string {
    return SEND_OUTCOME_LABELS[send.outcome];
  }

  protected isBadOutcome(send: NodeConfigurationSend): boolean {
    return (
      send.outcome === NodeConfigurationOutcome.Refused ||
      send.outcome === NodeConfigurationOutcome.NoAnswer
    );
  }

  // Dropped, not just hidden, so it does not come back unasked once the change is undone.
  private dropStaleConfirmation(): void {
    if (this.confirmation() && !this.shownConfirmation()) {
      this.confirmation.set(null);
    }
  }

  private isStillWhatWasAsked(pending: PendingConfirmation): boolean {
    return (
      !this.isFollower() &&
      !this.isSending() &&
      !this.isAwaitingAnswer() &&
      this.canSend() &&
      pending.nodeId === this.node().id &&
      isSameConfiguration(pending.request, this.request())
    );
  }
}
