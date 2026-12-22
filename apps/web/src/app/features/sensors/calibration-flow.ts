import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import {
  CALIBRATED_METRICS,
  CalibrationWarningKind,
  buildSensorKey,
  type CalibrationProposal,
  type CalibrationReference,
  type MetricKey,
  type ProposedOffset,
  type SensorAddress,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  MILLISECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_MINUTE,
} from '../../shared/time';
import {
  RULES_ACT_ON_CORRECTED_READINGS,
  formatMetricValue,
  formatOffset,
  labelMetric,
} from './calibration-words';
import type { SensorRow } from './sensor-rows';

export type CalibrationStep =
  'choosing' | 'averaging' | 'reviewing' | 'confirmed';

/** Short enough to wait for at a bench; long enough to average out a few readings' noise. */
export const WINDOW_MINUTE_CHOICES: readonly number[] = [1, 2, 5, 10];
export const DEFAULT_WINDOW_MINUTES = 5;
const MEAN_REFERENCE = 'mean';
const FEWEST_SENSORS_IN_A_MEDIUM = 2;
const PROGRESS_TICK_MILLISECONDS = MILLISECONDS_PER_SECOND;
const PERCENT = 100;

export function isBeyondLimit(sensor: ProposedOffset): boolean {
  return sensor.warnings.some(
    (warning) => warning.kind === CalibrationWarningKind.BeyondLimit,
  );
}

export function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.max(
    0,
    Math.ceil(milliseconds / MILLISECONDS_PER_SECOND),
  );
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  const seconds = totalSeconds % SECONDS_PER_MINUTE;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

@Component({
  selector: 'temp-calibration-flow',
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatProgressBarModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (step()) {
      @case ('choosing') {
        <p class="lead">
          Put the sensors together in one medium, such as a glass of water, and
          let them settle. Then choose them here, and the server averages each
          one over the window.
        </p>
        <div class="choices">
          <mat-form-field>
            <mat-label>Metric</mat-label>
            <mat-select
              [value]="metric()"
              (selectionChange)="chooseMetric($event.value)"
            >
              @for (choice of metricChoices; track choice) {
                <mat-option [value]="choice">{{
                  labelMetric(choice)
                }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          <mat-form-field>
            <mat-label>Average over</mat-label>
            <mat-select
              [value]="windowMinutes()"
              (selectionChange)="windowMinutes.set($event.value)"
            >
              @for (minutes of windowChoices; track minutes) {
                <mat-option [value]="minutes"
                  >{{ minutes }}
                  {{ minutes === 1 ? 'minute' : 'minutes' }}</mat-option
                >
              }
            </mat-select>
          </mat-form-field>
        </div>

        <fieldset class="sensors">
          <legend>Sensors in the medium</legend>
          @for (row of eligibleRows(); track row.key) {
            <mat-checkbox
              [checked]="isChosen(row)"
              (change)="toggleSensor(row, $event.checked)"
              >{{ row.nodeName }} · {{ row.sensorId }}</mat-checkbox
            >
          } @empty {
            <p class="sub">
              No sensor has reported {{ labelMetric(metric()).toLowerCase() }}.
            </p>
          }
        </fieldset>

        <mat-form-field class="reference">
          <mat-label>Reference</mat-label>
          <mat-select
            [value]="referenceKey()"
            (selectionChange)="referenceKey.set($event.value)"
          >
            <mat-option [value]="meanReference"
              >The mean of them all</mat-option
            >
            @for (row of chosenRows(); track row.key) {
              <mat-option [value]="row.key"
                >Trust {{ row.nodeName }} · {{ row.sensorId }}</mat-option
              >
            }
          </mat-select>
        </mat-form-field>

        @if (isFollower()) {
          <p class="sub">Only the leader calibrates sensors.</p>
        }
        <div class="actions">
          <button
            mat-flat-button
            type="button"
            [disabled]="!canStart()"
            (click)="startAveraging()"
          >
            Start averaging
          </button>
        </div>
      }
      @case ('averaging') {
        <p class="lead" role="status">
          Averaging {{ chosenRows().length }} sensors'
          {{ labelMetric(metric()).toLowerCase() }}: {{ remaining() }} left of
          {{ windowMinutes() }}
          {{ windowMinutes() === 1 ? 'minute' : 'minutes' }}. Leave them in the
          medium.
        </p>
        <mat-progress-bar
          mode="determinate"
          [value]="progressPercent()"
          aria-label="Averaging progress"
        />
        <div class="actions">
          <button mat-button type="button" (click)="startAgain()">
            Cancel
          </button>
        </div>
      }
      @case ('reviewing') {
        @if (proposal(); as shownProposal) {
          <p class="lead">
            Against {{ describeReference(shownProposal.reference) }}, every
            sensor should have read
            <strong>{{
              formatMetricValue(
                shownProposal.metric,
                shownProposal.referenceValue
              )
            }}</strong
            >.
          </p>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Sensor</th>
                  <th scope="col">Averaged</th>
                  <th scope="col">Now</th>
                  <th scope="col">Proposed</th>
                </tr>
              </thead>
              <tbody>
                @for (
                  sensor of shownProposal.sensors;
                  track sensor.nodeId + sensor.sensorId
                ) {
                  <tr [class.refused]="isBeyondLimit(sensor)">
                    <th scope="row">
                      {{ sensor.nodeId }} · {{ sensor.sensorId }}
                      <span class="count"
                        >{{ sensor.sampleCount }} readings</span
                      >
                    </th>
                    <td>
                      {{
                        formatMetricValue(shownProposal.metric, sensor.rawMean)
                      }}
                    </td>
                    <td>
                      {{
                        sensor.currentOffset === null
                          ? 'none'
                          : formatOffset(
                              shownProposal.metric,
                              sensor.currentOffset
                            )
                      }}
                    </td>
                    <td class="proposed">
                      {{
                        formatOffset(
                          shownProposal.metric,
                          sensor.proposedOffset
                        )
                      }}
                    </td>
                  </tr>
                  @for (warning of sensor.warnings; track warning.kind) {
                    <tr class="warning">
                      <td colspan="4" role="note">
                        <span aria-hidden="true">&#9888;</span>
                        {{ sensor.sensorId }}: {{ warning.message }}
                      </td>
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>
          <p class="safety" role="note">
            <strong>{{ rulesNotice }}</strong> Readings already stored keep
            their values, and each sensor's raw reading is kept beside the
            corrected one.
          </p>
          <div class="actions">
            <button mat-button type="button" (click)="startAgain()">
              Start again
            </button>
            <button
              mat-flat-button
              type="button"
              [disabled]="!canConfirm()"
              (click)="confirm(shownProposal)"
            >
              {{ isSending() ? 'Confirming…' : 'Confirm offsets' }}
            </button>
          </div>
        }
      }
      @case ('confirmed') {
        <p class="lead" role="status">
          Offsets confirmed. Every reading from now on carries them.
        </p>
        <div class="actions">
          <button mat-button type="button" (click)="startAgain()">
            Calibrate again
          </button>
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .lead {
      margin: 0 0 1rem;
    }
    .sub {
      opacity: 0.75;
      font-size: 0.9rem;
    }
    .choices {
      display: flex;
      flex-wrap: wrap;
      gap: 0 1rem;
    }
    .sensors {
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 0.5rem;
      padding: 0.5rem 0.75rem;
      margin: 0 0 1rem;
      display: flex;
      flex-direction: column;
    }
    .sensors legend {
      padding: 0 0.25rem;
      font-size: 0.85rem;
    }
    .reference {
      width: 100%;
      max-width: 24rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      justify-content: flex-end;
      margin-top: 1rem;
    }
    .table-scroll {
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    th,
    td {
      padding: 0.5rem;
      text-align: right;
      border-bottom: 1px solid var(--mat-sys-outline-variant);
      white-space: nowrap;
    }
    th[scope='row'],
    thead th:first-child {
      text-align: left;
    }
    thead th {
      font-size: 0.75rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      opacity: 0.75;
      font-weight: 500;
    }
    .count {
      display: block;
      font-size: 0.75rem;
      opacity: 0.6;
      font-weight: 400;
    }
    .proposed {
      font-weight: 600;
    }
    .warning td {
      text-align: left;
      white-space: normal;
      color: var(--temp-gauge-orange);
      font-size: 0.85rem;
    }
    .refused .proposed {
      color: var(--mat-sys-error);
    }
    .safety {
      margin: 1rem 0 0;
      padding: 0.6rem 0.8rem;
      border-radius: 0.5rem;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
  `,
})
export class CalibrationFlow {
  private readonly api = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly rows = input.required<readonly SensorRow[]>();
  readonly isFollower = input(false);
  readonly confirmed = output<void>();

  protected readonly metricChoices = CALIBRATED_METRICS;
  protected readonly windowChoices = WINDOW_MINUTE_CHOICES;
  protected readonly meanReference = MEAN_REFERENCE;
  protected readonly rulesNotice = RULES_ACT_ON_CORRECTED_READINGS;
  protected readonly labelMetric = labelMetric;
  protected readonly formatOffset = formatOffset;
  protected readonly formatMetricValue = formatMetricValue;
  protected readonly isBeyondLimit = isBeyondLimit;

  readonly step = signal<CalibrationStep>('choosing');
  readonly metric = signal<MetricKey>('temperature');
  readonly windowMinutes = signal(DEFAULT_WINDOW_MINUTES);
  readonly referenceKey = signal<string>(MEAN_REFERENCE);
  private readonly chosenKeys = signal<ReadonlySet<string>>(new Set());
  readonly proposal = signal<CalibrationProposal | null>(null);
  readonly isSending = signal(false);
  private readonly averagingStartedAt = signal<number | null>(null);
  private readonly now = signal(Date.now());
  private progressTimer: ReturnType<typeof setInterval> | undefined;
  private averagingRun = 0;

  protected readonly eligibleRows = computed(() =>
    this.rows().filter((row) =>
      row.metrics.some(
        (metric) => metric.metric === this.metric() && metric.value !== null,
      ),
    ),
  );
  readonly chosenRows = computed(() =>
    this.eligibleRows().filter((row) => this.chosenKeys().has(row.key)),
  );
  protected readonly canStart = computed(
    () =>
      !this.isFollower() &&
      this.chosenRows().length >= FEWEST_SENSORS_IN_A_MEDIUM,
  );
  private readonly elapsedMilliseconds = computed(() => {
    const startedAt = this.averagingStartedAt();
    return startedAt === null ? 0 : this.now() - startedAt;
  });
  private readonly windowMilliseconds = computed(
    () => this.windowMinutes() * MILLISECONDS_PER_MINUTE,
  );
  protected readonly progressPercent = computed(() =>
    Math.min(
      PERCENT,
      (PERCENT * this.elapsedMilliseconds()) / this.windowMilliseconds(),
    ),
  );
  protected readonly remaining = computed(() =>
    formatCountdown(this.windowMilliseconds() - this.elapsedMilliseconds()),
  );
  protected readonly canConfirm = computed(() => {
    const proposal = this.proposal();
    return (
      proposal !== null &&
      !this.isSending() &&
      !this.isFollower() &&
      !proposal.sensors.some(isBeyondLimit)
    );
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.stopProgress());
  }

  protected isChosen(row: SensorRow): boolean {
    return this.chosenKeys().has(row.key);
  }

  protected chooseMetric(metric: MetricKey): void {
    this.metric.set(metric);
    this.referenceKey.set(MEAN_REFERENCE);
  }

  toggleSensor(row: SensorRow, isChosen: boolean): void {
    this.chosenKeys.update((keys) => {
      const next = new Set(keys);
      if (isChosen) next.add(row.key);
      else next.delete(row.key);
      return next;
    });
    if (!isChosen && this.referenceKey() === row.key) {
      this.referenceKey.set(MEAN_REFERENCE);
    }
  }

  startAveraging(): void {
    if (!this.canStart()) return;
    this.averagingRun += 1;
    const run = this.averagingRun;
    this.averagingStartedAt.set(Date.now());
    this.now.set(Date.now());
    this.step.set('averaging');
    this.progressTimer = setInterval(
      () => this.advanceProgress(run),
      PROGRESS_TICK_MILLISECONDS,
    );
  }

  startAgain(): void {
    this.averagingRun += 1;
    this.stopProgress();
    this.proposal.set(null);
    this.isSending.set(false);
    this.averagingStartedAt.set(null);
    this.step.set('choosing');
  }

  confirm(proposal: CalibrationProposal): void {
    if (!this.canConfirm()) return;
    this.isSending.set(true);
    this.api
      .confirmCalibrations({
        metric: proposal.metric,
        offsets: proposal.sensors.map((sensor) => ({
          nodeId: sensor.nodeId,
          sensorId: sensor.sensorId,
          offset: sensor.proposedOffset,
        })),
      })
      .subscribe({
        next: () => {
          this.isSending.set(false);
          this.step.set('confirmed');
          this.confirmed.emit();
        },
        error: () => this.isSending.set(false),
      });
  }

  protected describeReference(reference: CalibrationReference): string {
    if (reference === MEAN_REFERENCE) return 'the mean of them all';
    return `${reference.nodeId} · ${reference.sensorId}`;
  }

  private advanceProgress(run: number): void {
    this.now.set(Date.now());
    if (this.elapsedMilliseconds() < this.windowMilliseconds()) return;
    this.stopProgress();
    this.requestProposal(run);
  }

  private requestProposal(run: number): void {
    const sensors: SensorAddress[] = this.chosenRows().map((row) => ({
      nodeId: row.nodeId,
      sensorId: row.sensorId,
    }));
    this.api
      .proposeCalibrations({
        metric: this.metric(),
        windowMinutes: this.windowMinutes(),
        reference: this.findReference(sensors),
        sensors,
      })
      .subscribe({
        next: (proposal) => {
          if (run !== this.averagingRun) return;
          this.proposal.set(proposal);
          this.step.set('reviewing');
        },
        error: () => {
          if (run === this.averagingRun) this.startAgain();
        },
      });
  }

  private findReference(
    sensors: readonly SensorAddress[],
  ): CalibrationReference {
    const key = this.referenceKey();
    return (
      sensors.find((sensor) => buildSensorKey(sensor) === key) ?? MEAN_REFERENCE
    );
  }

  private stopProgress(): void {
    clearInterval(this.progressTimer);
    this.progressTimer = undefined;
  }
}
