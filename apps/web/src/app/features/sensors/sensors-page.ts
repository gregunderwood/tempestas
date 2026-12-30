import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { Observable } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import {
  CALIBRATION_OFFSET_LIMITS,
  GAUGE_METRICS,
  type MetricKey,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { injectLiveCalibrations } from '../../core/live-calibrations';
import { injectLiveNodes } from '../../core/live-nodes';
import { injectLiveReadings } from '../../core/live-readings';
import { injectLiveSource } from '../../core/live-source';
import { RealtimeService } from '../../core/realtime.service';
import { FollowerNotice } from '../../shared/follower-notice';
import { isFollowing } from '../../shared/leadership';
import { CalibrationFlow } from './calibration-flow';
import {
  RULES_ACT_ON_CORRECTED_READINGS,
  describeMethod,
  formatMetricValue,
  formatOffset,
  labelMetric,
} from './calibration-words';
import { checkHandOffset } from './hand-offset';
import {
  buildSensorRows,
  type MetricCalibration,
  type SensorRow,
} from './sensor-rows';

@Component({
  selector: 'temp-sensors-page',
  imports: [
    DatePipe,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    CalibrationFlow,
    FollowerNotice,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-follower-notice />
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Sensors</mat-card-title>
        <mat-card-subtitle
          >Each reading is stored as raw plus its sensor's
          offset</mat-card-subtitle
        >
      </mat-card-header>
      <mat-card-content>
        @for (row of rows(); track row.key) {
          <section
            class="sensor"
            [attr.aria-label]="row.nodeName + ' ' + row.sensorId"
          >
            <h3 class="sensor__name">
              <a [routerLink]="['/nodes', row.nodeId]">{{ row.nodeName }}</a>
              · {{ row.sensorId }}
            </h3>
            <ul class="metrics">
              @for (metric of row.metrics; track metric.metric) {
                <li class="metric">
                  <div class="metric__line">
                    <span class="metric__label">{{
                      labelMetric(metric.metric)
                    }}</span>
                    <span class="metric__value">{{
                      formatMetricValue(metric.metric, metric.value)
                    }}</span>
                    <span class="metric__offset">
                      @if (metric.calibration; as calibration) {
                        Offset
                        {{ formatOffset(metric.metric, calibration.offset) }}
                        <span class="metric__set"
                          >{{ describeMethod(calibration.method) }},
                          {{ calibration.setAt | date: 'MMM d, HH:mm' }}</span
                        >
                      } @else {
                        No offset
                      }
                    </span>
                  </div>
                  @if (!isFollower() && row.nodeUuid !== null) {
                    @if (isEditing(row, metric)) {
                      <form
                        class="editor"
                        (submit)="
                          $event.preventDefault(); saveHandOffset(row, metric)
                        "
                      >
                        <mat-form-field subscriptSizing="dynamic">
                          <mat-label
                            >Offset ({{ unitOf(metric.metric) }})</mat-label
                          >
                          <input
                            matInput
                            type="number"
                            inputmode="decimal"
                            step="any"
                            [value]="draftOffset()"
                            (input)="draftOffset.set($any($event.target).value)"
                          />
                          <mat-hint
                            >Within ±{{ limitOf(metric.metric) }}
                            {{ unitOf(metric.metric) }}</mat-hint
                          >
                        </mat-form-field>
                        @if (draftProblem(metric.metric); as problem) {
                          <p class="problem">{{ problem }}</p>
                        }
                        <p class="safety" role="note">{{ rulesNotice }}</p>
                        <div class="actions">
                          <button
                            mat-button
                            type="button"
                            (click)="stopEditing()"
                          >
                            Cancel
                          </button>
                          <button
                            mat-flat-button
                            type="submit"
                            [disabled]="
                              draftProblem(metric.metric) !== null || isSaving()
                            "
                          >
                            Save offset
                          </button>
                        </div>
                      </form>
                    } @else if (isConfirmingClear(row, metric)) {
                      <div class="editor">
                        <p class="safety" role="note">
                          Clear the
                          {{ labelMetric(metric.metric).toLowerCase() }} offset
                          of {{ row.sensorId }}? {{ rulesNotice }}
                        </p>
                        <div class="actions">
                          <button
                            mat-button
                            type="button"
                            (click)="stopEditing()"
                          >
                            Keep it
                          </button>
                          <button
                            mat-flat-button
                            type="button"
                            [disabled]="isSaving()"
                            (click)="clearOffset(row, metric)"
                          >
                            Clear offset
                          </button>
                        </div>
                      </div>
                    } @else {
                      <div class="actions actions--row">
                        <button
                          mat-button
                          type="button"
                          [attr.aria-label]="
                            'Set ' +
                            labelMetric(metric.metric).toLowerCase() +
                            ' offset of ' +
                            row.sensorId +
                            ' by hand'
                          "
                          (click)="startEditing(row, metric)"
                        >
                          Set by hand
                        </button>
                        @if (metric.calibration) {
                          <button
                            mat-button
                            type="button"
                            [attr.aria-label]="
                              'Clear ' +
                              labelMetric(metric.metric).toLowerCase() +
                              ' offset of ' +
                              row.sensorId
                            "
                            (click)="startClearing(row, metric)"
                          >
                            Clear
                          </button>
                        }
                      </div>
                    }
                  }
                </li>
              }
            </ul>
          </section>
        } @empty {
          <p>No sensor has reported yet.</p>
        }
      </mat-card-content>
    </mat-card>

    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Calibrate in one medium</mat-card-title>
      </mat-card-header>
      <mat-card-content>
        <temp-calibration-flow
          [rows]="rows()"
          [isFollower]="isFollower()"
          (confirmed)="liveCalibrations.refresh()"
        />
      </mat-card-content>
    </mat-card>

    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Recent changes</mat-card-title>
      </mat-card-header>
      <mat-card-content>
        @if (changes().length === 0) {
          <p>No offset has been set yet.</p>
        } @else {
          <ul class="changes">
            @for (change of changes(); track $index) {
              <li>
                <span class="changes__when">{{
                  change.changedAt | date: 'MMM d, HH:mm'
                }}</span>
                {{ change.nodeId }} · {{ change.sensorId }}
                {{ labelMetric(change.metric).toLowerCase() }}:
                {{
                  change.oldOffset === null
                    ? 'none'
                    : formatOffset(change.metric, change.oldOffset)
                }}
                →
                {{
                  change.newOffset === null
                    ? 'none'
                    : formatOffset(change.metric, change.newOffset)
                }}
                <span class="changes__how"
                  >({{ describeMethod(change.method) }})</span
                >
              </li>
            }
          </ul>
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
    .sensor + .sensor {
      margin-top: 1.25rem;
    }
    .sensor__name {
      margin: 0 0 0.25rem;
      font-size: 1rem;
      font-weight: 500;
    }
    .sensor__name a {
      color: var(--mat-sys-primary);
      text-decoration: none;
    }
    .metrics {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
    }
    .metric {
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 0.5rem;
      padding: 0.5rem 0.75rem;
    }
    .metric__line {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0.25rem 1rem;
      font-variant-numeric: tabular-nums;
    }
    .metric__label {
      min-width: 6.5rem;
      font-weight: 500;
    }
    .metric__value {
      min-width: 6rem;
      font-size: 1.05rem;
    }
    .metric__set {
      display: inline-block;
      font-size: 0.8rem;
      opacity: 0.7;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      justify-content: flex-end;
    }
    .actions--row {
      margin-top: 0.15rem;
    }
    .editor {
      margin-top: 0.5rem;
    }
    .problem {
      color: var(--mat-sys-error);
      margin: 0.25rem 0;
      font-size: 0.85rem;
    }
    .safety {
      margin: 0.5rem 0;
      padding: 0.5rem 0.75rem;
      border-radius: 0.5rem;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      font-size: 0.9rem;
    }
    .changes {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      font-variant-numeric: tabular-nums;
    }
    .changes__when {
      display: inline-block;
      min-width: 7rem;
      opacity: 0.75;
    }
    .changes__how {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class SensorsPage {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);

  private readonly readings = injectLiveReadings().readings;
  private readonly nodes = injectLiveNodes().nodes;
  protected readonly liveCalibrations = injectLiveCalibrations();
  private readonly changeSource = injectLiveSource((options) =>
    this.api.fetchCalibrationChanges(options),
  );

  protected readonly rulesNotice = RULES_ACT_ON_CORRECTED_READINGS;
  protected readonly labelMetric = labelMetric;
  protected readonly formatOffset = formatOffset;
  protected readonly formatMetricValue = formatMetricValue;
  protected readonly describeMethod = describeMethod;

  readonly rows = computed<SensorRow[]>(() =>
    buildSensorRows(
      this.readings(),
      this.nodes(),
      this.liveCalibrations.calibrations(),
    ),
  );
  protected readonly changes = computed(
    () => this.changeSource.latest()?.payload ?? [],
  );
  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );

  private readonly editingKey = signal<string | null>(null);
  private readonly clearingKey = signal<string | null>(null);
  readonly draftOffset = signal('');
  readonly isSaving = signal(false);

  constructor() {
    this.refetchChangesOnEveryPush();
  }

  protected unitOf(metric: MetricKey): string {
    return GAUGE_METRICS[metric].unit;
  }

  protected limitOf(metric: MetricKey): number {
    return CALIBRATION_OFFSET_LIMITS[metric];
  }

  protected isEditing(row: SensorRow, metric: MetricCalibration): boolean {
    return this.editingKey() === choiceKey(row, metric);
  }

  protected isConfirmingClear(
    row: SensorRow,
    metric: MetricCalibration,
  ): boolean {
    return this.clearingKey() === choiceKey(row, metric);
  }

  protected draftProblem(metric: MetricKey): string | null {
    const check = checkHandOffset(metric, this.draftOffset());
    return check.isAccepted ? null : check.reason;
  }

  startEditing(row: SensorRow, metric: MetricCalibration): void {
    this.clearingKey.set(null);
    this.draftOffset.set(String(metric.calibration?.offset ?? ''));
    this.editingKey.set(choiceKey(row, metric));
  }

  startClearing(row: SensorRow, metric: MetricCalibration): void {
    this.editingKey.set(null);
    this.clearingKey.set(choiceKey(row, metric));
  }

  stopEditing(): void {
    this.editingKey.set(null);
    this.clearingKey.set(null);
    this.isSaving.set(false);
  }

  saveHandOffset(row: SensorRow, metric: MetricCalibration): void {
    const check = checkHandOffset(metric.metric, this.draftOffset());
    if (!check.isAccepted || row.nodeUuid === null) return;
    this.isSaving.set(true);
    this.sendThenRefresh(
      this.api.setCalibration(row.nodeUuid, row.sensorId, metric.metric, {
        offset: check.offset,
      }),
    );
  }

  clearOffset(row: SensorRow, metric: MetricCalibration): void {
    if (row.nodeUuid === null) return;
    this.isSaving.set(true);
    this.sendThenRefresh(
      this.api.clearCalibration(row.nodeUuid, row.sensorId, metric.metric),
    );
  }

  // The interceptor has already said why a request failed, so a failure only re-enables the buttons.
  private sendThenRefresh(request: Observable<unknown>): void {
    request.subscribe({
      next: () => {
        this.stopEditing();
        this.liveCalibrations.refresh();
      },
      error: () => this.isSaving.set(false),
    });
  }

  // The log is short and changes only when an offset does, so each push fetches it again.
  private refetchChangesOnEveryPush(): void {
    effect(() => {
      if (this.realtime.calibrationsPush() === null) return;
      untracked(() => this.changeSource.refresh());
    });
  }
}

function choiceKey(row: SensorRow, metric: MetricCalibration): string {
  return `${row.key}/${metric.metric}`;
}
