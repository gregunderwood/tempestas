import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { EnrichmentDayRow } from './co2-enrichment-rows';

@Component({
  selector: 'temp-co2-enrichment-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="enrichment-scroll">
      <table class="enrichment-days">
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col" class="enrichment-days__number">Average CO₂</th>
            @if (hasTarget()) {
              <th scope="col" class="enrichment-days__number">Below target</th>
            }
            <th scope="col" class="enrichment-days__number">Generator on</th>
            @if (hasExhaustFan()) {
              <th scope="col" class="enrichment-days__number">
                Exhaust while on
              </th>
            }
            <th scope="col" class="enrichment-days__number">No readings</th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.from) {
            <tr>
              <th scope="row">{{ row.label }}</th>
              <td class="enrichment-days__number">{{ row.averageCo2 }}</td>
              @if (hasTarget()) {
                <td class="enrichment-days__number">{{ row.belowTarget }}</td>
              }
              <td class="enrichment-days__number">{{ row.generatorOn }}</td>
              @if (hasExhaustFan()) {
                <td class="enrichment-days__number">
                  {{ row.exhaustWhileGeneratorOn }}
                </td>
              }
              <td class="enrichment-days__number">
                {{ row.withoutReadings }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: `
    .enrichment-scroll {
      overflow-x: auto;
    }
    .enrichment-days {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.85rem;
      font-variant-numeric: tabular-nums;
    }
    .enrichment-days th,
    .enrichment-days td {
      text-align: left;
      vertical-align: top;
      padding: 0.2rem 0.4rem;
    }
    .enrichment-days th[scope='row'] {
      font-weight: normal;
      white-space: nowrap;
    }
    .enrichment-days .enrichment-days__number {
      text-align: right;
      white-space: nowrap;
    }
  `,
})
export class Co2EnrichmentTable {
  readonly rows = input.required<readonly EnrichmentDayRow[]>();
  readonly hasTarget = input.required<boolean>();
  readonly hasExhaustFan = input.required<boolean>();
}
