import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatCardModule } from '@angular/material/card';

@Component({
  selector: 'temp-report-placeholder-card',
  imports: [MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', 'data-testid': 'report-placeholder' },
  template: `
    <mat-card
      appearance="outlined"
      class="placeholder"
      [style.min-height.rem]="heightRem()"
    >
      <span class="placeholder__bar placeholder__bar--title"></span>
      <span class="placeholder__bar placeholder__bar--subtitle"></span>
      <span class="placeholder__block"></span>
    </mat-card>
  `,
  styles: `
    :host {
      display: block;
    }
    .placeholder {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding: 1rem;
    }
    .placeholder__bar,
    .placeholder__block {
      display: block;
      border-radius: 0.5rem;
      background: var(--mat-sys-surface-container-highest);
      animation: placeholder-pulse 1.6s ease-in-out infinite;
    }
    .placeholder__bar--title {
      width: 45%;
      height: 1.25rem;
    }
    .placeholder__bar--subtitle {
      width: 30%;
      height: 0.85rem;
    }
    .placeholder__block {
      flex: 1 1 auto;
      margin-top: 0.5rem;
    }
    @keyframes placeholder-pulse {
      50% {
        opacity: 0.45;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .placeholder__bar,
      .placeholder__block {
        animation: none;
      }
    }
  `,
})
export class ReportPlaceholderCard {
  readonly heightRem = input.required<number>();
}
