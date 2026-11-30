import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import type { ZoneStaleSensorPeriods } from '@tempestas/domain';
import {
  buildStaleSensorPeriodRows,
  describeStaleSensorPeriodCount,
} from './stale-sensor-period-rows';

@Component({
  selector: 'temp-stale-sensor-periods-card',
  imports: [MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>{{ zone().zoneName }}</mat-card-title>
        <mat-card-subtitle>Stale sensors</mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        <p class="stale-summary">{{ periodCount() }}</p>
        @if (rows().length > 0) {
          <table class="stale-periods">
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">What the rules did</th>
              </tr>
            </thead>
            <tbody>
              @for (row of rows(); track row.startedAt + row.what) {
                <tr [class.stale-periods__ongoing]="row.isOngoing">
                  <th scope="row">{{ row.from }}</th>
                  <td class="stale-periods__to">{{ row.to }}</td>
                  <td>{{ row.what }}</td>
                </tr>
              }
            </tbody>
          </table>
        }
        <p class="stale-legend">Times are {{ zone().timezone }}.</p>
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    .stale-summary {
      font-size: 0.9rem;
    }
    .stale-legend {
      font-size: 0.8rem;
      opacity: 0.7;
    }
    .stale-periods {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.85rem;
      font-variant-numeric: tabular-nums;
    }
    .stale-periods th,
    .stale-periods td {
      text-align: left;
      vertical-align: top;
      padding: 0.2rem 0.4rem;
    }
    .stale-periods th[scope='row'],
    .stale-periods__to {
      font-weight: normal;
      white-space: nowrap;
    }
    .stale-periods__ongoing td {
      color: var(--temp-gauge-orange);
    }
  `,
})
export class StaleSensorPeriodsCard {
  readonly zone = input.required<ZoneStaleSensorPeriods>();
  readonly days = input.required<number>();

  protected readonly periodCount = computed(() =>
    describeStaleSensorPeriodCount(this.zone(), this.days()),
  );
  protected readonly rows = computed(() =>
    buildStaleSensorPeriodRows(this.zone()),
  );
}
