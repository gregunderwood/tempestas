import {
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChild,
  input,
  TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { SourceState } from '../../core/live-source';
import { Pinboard } from '../../shared/pinboard/pinboard';
import { ReportLoadStatus } from './report-load-status';
import { ReportPlaceholderCard } from './report-placeholder-card';

interface Placeholder {
  key: string;
  heightRem: number;
}

@Component({
  selector: 'temp-report-section',
  imports: [
    NgTemplateOutlet,
    Pinboard,
    ReportLoadStatus,
    ReportPlaceholderCard,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      aria-labelledby="temp-report-heading"
      [attr.aria-busy]="isFirstLoad()"
    >
      <h2 id="temp-report-heading">{{ heading() }}</h2>
      <p class="temp-muted">{{ description() }}</p>
      <ng-content select="[tempReportControls]" />
      <temp-report-load-status [state]="state()" [subject]="subject()" />
      @if (isEmpty()) {
        <p class="temp-muted">{{ emptyMessage() }}</p>
      }
      @if (isFirstLoad()) {
        <temp-pinboard
          [items]="placeholders()"
          [identify]="identifyPlaceholder"
          [nameOf]="identifyPlaceholder"
          [columnMinimumRem]="cardMinimumRem()"
        >
          <ng-template let-placeholder>
            <temp-report-placeholder-card [heightRem]="placeholder.heightRem" />
          </ng-template>
        </temp-pinboard>
      } @else {
        <temp-pinboard
          [items]="cards()"
          [identify]="identifyCard()"
          [nameOf]="identifyCard()"
          [columnMinimumRem]="cardMinimumRem()"
        >
          <ng-template let-card>
            <div data-testid="report-card">
              <ng-container
                *ngTemplateOutlet="cardTemplate(); context: { $implicit: card }"
              />
            </div>
          </ng-template>
        </temp-pinboard>
      }
    </section>
  `,
  styles: `
    h2 {
      margin: 0 0 0.25rem;
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class ReportSection<Card> {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly subject = input.required<string>();
  readonly state = input.required<SourceState>();
  readonly isEmpty = input.required<boolean>();
  readonly emptyMessage = input.required<string>();
  readonly cards = input.required<readonly Card[]>();
  readonly identifyCard = input.required<(card: Card) => string>();
  readonly cardMinimumRem = input.required<number>();
  readonly placeholderHeightsRem = input.required<readonly number[]>();

  protected readonly cardTemplate = contentChild.required('reportCard', {
    read: TemplateRef,
  });
  protected readonly isFirstLoad = computed(() => this.state() === 'loading');
  protected readonly placeholders = computed(() =>
    this.placeholderHeightsRem().map((heightRem, position): Placeholder => ({
      key: `placeholder-${position}`,
      heightRem,
    })),
  );
  protected readonly identifyPlaceholder = (placeholder: Placeholder): string =>
    placeholder.key;
}

export function hasLoadedNothing(
  state: SourceState,
  items: readonly unknown[],
): boolean {
  return state !== 'loading' && items.length === 0;
}
