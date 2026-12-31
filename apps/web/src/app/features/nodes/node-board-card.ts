import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import {
  MAX_DEAD_MAN_S,
  NodeRebootOutcome,
  type Node,
  type NodeRebootRequest,
} from '@tempestas/domain';
import { formatHoldTime } from './hold-time-words';
import {
  describeI2c,
  describeMissingBus,
  describeOneWire,
  describeReboot,
  describeRebootRisks,
  explainFixedSettings,
  explainMissingBoard,
  isRebooting,
  listBootLevels,
  listProbes,
} from './node-board-view';
import { StrandedBootLevels } from './stranded-boot-levels';

interface PendingReboot extends NodeRebootRequest {
  nodeId: string;
}

@Component({
  selector: 'temp-node-board-card',
  imports: [
    DatePipe,
    DecimalPipe,
    MatButtonModule,
    MatCardModule,
    MatProgressBarModule,
    StrandedBootLevels,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Board</mat-card-title>
        @if (node().board?.model; as model) {
          <mat-card-subtitle>{{ model }}</mat-card-subtitle>
        }
      </mat-card-header>
      <mat-card-content>
        @if (missingBoardReason(); as reason) {
          <p class="quiet">{{ reason }}</p>
        }
        <temp-stranded-boot-levels [node]="node()" />
        @if (node().board; as board) {
          @if (board.problem; as problem) {
            <p class="problem" role="alert">
              {{ node().displayName }} cannot change its boot settings:
              {{ problem }}
            </p>
          }
          @for (bus of board.missingBuses; track bus) {
            <p class="problem" role="alert">{{ describeMissingBus(bus) }}</p>
          }

          <section class="part">
            <div class="part__head">
              <h3>Buses</h3>
              @if (board.takesSettings && !isFollower()) {
                <button mat-button (click)="settingsEditRequested.emit()">
                  Edit board
                </button>
              }
            </div>
            <dl class="buses">
              <dt>I2C</dt>
              <dd>{{ i2c() }}</dd>
              <dt>1-wire</dt>
              <dd>{{ oneWire() }}</dd>
            </dl>
            @if (fixedSettingsReason(); as reason) {
              <p class="quiet">{{ reason }}</p>
            }
          </section>

          @if (probes().length > 0) {
            <section class="part">
              <h3>Probes</h3>
              <ul class="rows">
                @for (probe of probes(); track probe.rom) {
                  <li class="row" [class.row--bad]="probe.isMissing">
                    <span class="row__name">{{
                      probe.sensorId ?? 'Not named yet'
                    }}</span>
                    <span class="row__facts">
                      {{ probe.rom }} ·
                      @if (probe.isMissing) {
                        not found on the bus
                      } @else if (probe.temperatureC !== null) {
                        {{ probe.temperatureC | number: '1.1-1' }} °C
                      } @else {
                        no temperature
                      }
                    </span>
                  </li>
                }
              </ul>
            </section>
          }

          @if (bootLevels().length > 0) {
            <section class="part">
              <h3>Boot levels</h3>
              <ul class="rows">
                @for (line of bootLevels(); track line.pin) {
                  <li class="row" [class.row--unheld]="!line.isInPlace">
                    <span class="row__name">{{ line.deviceName }}</span>
                    <span class="row__facts">
                      BCM {{ line.pin }} · {{ line.description }}
                    </span>
                  </li>
                }
              </ul>
            </section>
          }

          @if (board.isWriting) {
            <p class="progress" role="status">Writing its boot settings…</p>
            <mat-progress-bar mode="indeterminate" />
          }

          @if (isRebooting()) {
            <p class="progress" role="status">
              {{ node().displayName }} is rebooting. Its relays are unsupervised
              until it is back.
            </p>
            <mat-progress-bar mode="indeterminate" />
          } @else if (shownConfirmation()) {
            <div class="confirm">
              <p>Reboot {{ node().displayName }}?</p>
              <p class="caution">
                Its relays are unsupervised while it boots: nothing switches or
                watches them until its agent starts, a minute or two later, and
                puts each one at its cut-off state. Its hold time does not cover
                a reboot.
              </p>
              @if (rebootRisks().length > 0) {
                <ul class="caution">
                  @for (risk of rebootRisks(); track risk) {
                    <li>{{ risk }}</li>
                  }
                </ul>
              }
              <p class="caution">
                If tempestas itself runs on this machine, this page, the server
                and the broker stop with it, and every other agent has no leader
                until it is back. Each holds its relays as they are, on or off,
                for its own hold time of up to {{ longestHoldTime }}, and then
                puts them at their cut-off state.
              </p>
              <p class="quiet">
                A boot level holds a line from about a second after power-on.
                Before that only a pull resistor does.
              </p>
              <div class="actions">
                <button mat-flat-button (click)="confirm()">Reboot now</button>
                <button mat-button (click)="confirmation.set(null)">
                  Cancel
                </button>
              </div>
            </div>
          } @else {
            @if (isRebootWaited()) {
              <p class="caution" role="status">
                Reboot needed: its new boot settings are written, and come into
                force when it next starts.
              </p>
            }
            @if (canReboot()) {
              <div class="actions">
                @if (isRebootWaited()) {
                  <button mat-flat-button (click)="ask()">Reboot</button>
                } @else {
                  <button mat-stroked-button (click)="ask()">Reboot</button>
                }
              </div>
            }
          }
          @if (finishedReboot(); as reboot) {
            <p class="last" [class.last--bad]="hasRebootFailed()">
              {{ describeReboot(reboot) }},
              {{ reboot.orderedAt | date: 'MMM d, HH:mm' }}
              @if (reboot.reason) {
                <span class="reason">{{ reboot.reason }}</span>
              }
            </p>
          }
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
    .buses {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 0.25rem 1rem;
      margin: 0.25rem 0 0;
    }
    .buses dt {
      font-weight: 500;
    }
    .buses dd {
      margin: 0;
    }
    .rows {
      list-style: none;
      margin: 0.25rem 0 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0 1rem;
    }
    .row__name {
      font-weight: 500;
    }
    .row__facts {
      font-size: 0.85rem;
      opacity: 0.8;
    }
    .row--unheld .row__facts {
      color: var(--temp-gauge-orange);
      opacity: 1;
    }
    .row--bad .row__facts {
      color: var(--mat-sys-error);
      opacity: 1;
    }
    .confirm p,
    .confirm ul {
      margin: 0 0 0.5rem;
    }
    .confirm ul {
      padding-left: 1.25rem;
    }
    .confirm .quiet {
      margin-bottom: 0.5rem;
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
    .quiet {
      margin: 0.25rem 0 0;
      font-size: 0.85rem;
      opacity: 0.75;
    }
    .last {
      margin: 0.25rem 0 0;
      font-size: 0.85rem;
    }
    .last--bad {
      color: var(--mat-sys-error);
    }
    .reason {
      display: block;
      opacity: 0.85;
    }
  `,
})
export class NodeBoardCard {
  readonly node = input.required<Node>();
  readonly isFollower = input(false);
  readonly isSendingReboot = input(false);
  readonly settingsEditRequested = output<void>();
  readonly rebootConfirmed = output<NodeRebootRequest>();

  protected readonly confirmation = signal<PendingReboot | null>(null);

  private readonly board = computed(() => this.node().board);
  private readonly summary = computed(() => this.node().configuration);

  protected readonly missingBoardReason = computed(() =>
    explainMissingBoard(this.node()),
  );
  protected readonly fixedSettingsReason = computed(() => {
    const board = this.board();
    return board && explainFixedSettings(board);
  });
  protected readonly i2c = computed(() => {
    const board = this.board();
    return board && describeI2c(board, this.summary());
  });
  protected readonly oneWire = computed(() => {
    const board = this.board();
    return board && describeOneWire(board, this.summary());
  });
  protected readonly probes = computed(() => {
    const board = this.board();
    return board ? listProbes(board, this.summary().sensor) : [];
  });
  protected readonly bootLevels = computed(() => {
    const board = this.board();
    return board ? listBootLevels(board, this.summary().lines) : [];
  });
  protected readonly rebootRisks = computed(() => {
    const board = this.board();
    return board ? describeRebootRisks(board, this.summary().lines) : [];
  });

  protected readonly isRebooting = computed(
    () => this.isSendingReboot() || isRebooting(this.node()),
  );
  // Settings its helper refused are in no file, so a reboot would not bring them in.
  protected readonly isRebootWaited = computed(() => {
    const board = this.board();
    return board !== null && board.isRebootNeeded && !board.problem;
  });
  protected readonly canReboot = computed(
    () =>
      this.board()?.takesReboot === true &&
      !this.board()?.isWriting &&
      this.node().online &&
      !this.isFollower() &&
      !this.isRebooting(),
  );
  protected readonly shownConfirmation = computed(() => {
    const pending = this.confirmation();
    return pending && this.isStillWhatWasAsked(pending) ? pending : null;
  });
  protected readonly finishedReboot = computed(() =>
    this.isRebooting() ? null : this.node().lastReboot,
  );
  protected readonly hasRebootFailed = computed(
    () => this.node().lastReboot?.outcome !== NodeRebootOutcome.Rebooted,
  );

  protected readonly longestHoldTime = formatHoldTime(MAX_DEAD_MAN_S);
  protected readonly describeMissingBus = describeMissingBus;
  protected readonly describeReboot = describeReboot;

  constructor() {
    effect(() => this.dropStaleConfirmation());
  }

  protected ask(): void {
    this.confirmation.set({
      nodeId: this.node().id,
      hostBootId: this.board()?.hostBootId ?? null,
    });
  }

  protected confirm(): void {
    const pending = this.shownConfirmation();
    this.confirmation.set(null);
    if (pending) this.rebootConfirmed.emit({ hostBootId: pending.hostBootId });
  }

  // Dropped, not just hidden, so it does not come back unasked once the node is back.
  private dropStaleConfirmation(): void {
    if (this.confirmation() && !this.shownConfirmation()) {
      this.confirmation.set(null);
    }
  }

  // A board that has started again since may need no reboot, and another node was never asked about.
  private isStillWhatWasAsked(pending: PendingReboot): boolean {
    return (
      this.canReboot() &&
      pending.nodeId === this.node().id &&
      pending.hostBootId === (this.board()?.hostBootId ?? null)
    );
  }
}
