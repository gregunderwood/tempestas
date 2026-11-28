import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import {
  CO2_ENRICHMENT_BUCKET_MINUTES,
  CO2_ENRICHMENT_LONGEST_HELD_MINUTES,
  type ZoneCo2Enrichment,
} from '@tempestas/domain';
import {
  buildEnrichmentDayRows,
  describeTarget,
  hasTarget,
  summariseEnrichment,
} from './co2-enrichment-rows';
import { Co2EnrichmentTable } from './co2-enrichment-table';

const RECENT_DAY_COUNT = 7;

@Component({
  selector: 'temp-co2-enrichment-card',
  imports: [MatCardModule, Co2EnrichmentTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>{{ zone().zoneName }}</mat-card-title>
        <mat-card-subtitle>{{ target() }}</mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        @if (zone().days.length > 0) {
          @for (line of summary(); track line) {
            <p class="enrichment-summary">{{ line }}</p>
          }
        } @else {
          <p class="enrichment-summary">
            No days: the daylight window has no length.
          </p>
        }
        <temp-co2-enrichment-table
          [rows]="recentRows()"
          [hasTarget]="hasTarget()"
          [hasExhaustFan]="zone().hasExhaustFan"
        />
        @if (earlierRows().length > 0) {
          <details>
            <summary>Earlier days</summary>
            <temp-co2-enrichment-table
              [rows]="earlierRows()"
              [hasTarget]="hasTarget()"
              [hasExhaustFan]="zone().hasExhaustFan"
            />
          </details>
        }
        <p class="enrichment-legend">
          Days are the zone's daylight window, {{ zone().timezone }}. A reading
          counts until the next one, for at most {{ longestHeldMinutes }} min,
          judged in {{ bucketMinutes }}-minute stretches.
          @if (zone().hasExhaustFan) {
            Exhaust while on is the fan's hours while the generator ran, venting
            the CO₂ it made.
          }
        </p>
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    .enrichment-summary {
      font-size: 0.9rem;
      margin: 0 0 0.25rem;
    }
    details {
      margin-top: 0.5rem;
    }
    .enrichment-legend {
      font-size: 0.8rem;
      opacity: 0.7;
    }
  `,
})
export class Co2EnrichmentCard {
  readonly zone = input.required<ZoneCo2Enrichment>();

  protected readonly bucketMinutes = CO2_ENRICHMENT_BUCKET_MINUTES;
  protected readonly longestHeldMinutes = CO2_ENRICHMENT_LONGEST_HELD_MINUTES;
  protected readonly target = computed(() => describeTarget(this.zone()));
  protected readonly hasTarget = computed(() => hasTarget(this.zone()));
  protected readonly summary = computed(() => summariseEnrichment(this.zone()));
  private readonly rows = computed(() => buildEnrichmentDayRows(this.zone()));
  protected readonly recentRows = computed(() =>
    this.rows().slice(0, RECENT_DAY_COUNT),
  );
  protected readonly earlierRows = computed(() =>
    this.rows().slice(RECENT_DAY_COUNT),
  );
}
