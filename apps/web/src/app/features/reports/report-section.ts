import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { SourceState } from '../../core/live-source';
import { ReportLoadStatus } from './report-load-status';

@Component({
  selector: 'temp-report-section',
  imports: [ReportLoadStatus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="temp-report-heading">
      <h2 id="temp-report-heading">{{ heading() }}</h2>
      <p class="temp-muted">{{ description() }}</p>
      <ng-content select="[tempReportControls]" />
      <temp-report-load-status [state]="state()" [subject]="subject()" />
      @if (isEmpty()) {
        <p class="temp-muted">{{ emptyMessage() }}</p>
      }
      <div
        class="temp-card-grid"
        [style.--temp-card-min-width]="cardMinWidth()"
      >
        <ng-content />
      </div>
    </section>
  `,
  styles: `
    h2 {
      margin: 0 0 0.25rem;
    }
    .temp-card-grid {
      display: grid;
      grid-template-columns: repeat(
        auto-fill,
        minmax(min(100%, var(--temp-card-min-width)), 1fr)
      );
      gap: 1rem;
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class ReportSection {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly subject = input.required<string>();
  readonly state = input.required<SourceState>();
  readonly isEmpty = input.required<boolean>();
  readonly emptyMessage = input.required<string>();
  readonly cardMinWidth = input.required<string>();
}

export function hasLoadedNothing(
  state: SourceState,
  items: readonly unknown[],
): boolean {
  return state !== 'loading' && items.length === 0;
}
