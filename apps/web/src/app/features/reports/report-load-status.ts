import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import type { SourceState } from '../../core/live-source';

const SPINNER_DIAMETER_PIXELS = 40;

@Component({
  selector: 'temp-report-load-status',
  imports: [MatProgressSpinnerModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div aria-live="polite">
      @switch (state()) {
        @case ('loading') {
          <div class="loading">
            <mat-progress-spinner
              mode="indeterminate"
              aria-hidden="true"
              data-testid="report-spinner"
              [diameter]="spinnerDiameter"
            />
            <p class="loading__words">Loading {{ subject() }}…</p>
          </div>
        }
        @case ('failed') {
          <p class="temp-alert">Could not load the {{ subject() }}.</p>
        }
        @case ('out-of-date') {
          <p class="temp-alert">
            Could not refresh the {{ subject() }}; the figures below may be out
            of date.
          </p>
        }
      }
    </div>
  `,
  styles: `
    .loading {
      display: flex;
      justify-content: center;
      padding: 0.5rem 0 1rem;
    }
    .loading__words {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .temp-alert {
      color: var(--temp-gauge-red);
    }
  `,
})
export class ReportLoadStatus {
  readonly state = input.required<SourceState>();
  readonly subject = input.required<string>();

  protected readonly spinnerDiameter = SPINNER_DIAMETER_PIXELS;
}
