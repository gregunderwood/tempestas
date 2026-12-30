import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { catchError, map, of, switchMap } from 'rxjs';
import type { ZoneRuleChange } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { IN_BACKGROUND } from '../../core/background-request';
import { describeRuleChange } from './rule-template-words';

export const RULE_CHANGES_SHOWN = 3;

type RuleChangesState =
  | { kind: 'loading' }
  | { kind: 'loaded'; changes: ZoneRuleChange[] }
  | { kind: 'failed' };

const LOADING: RuleChangesState = { kind: 'loading' };
const FAILED: RuleChangesState = { kind: 'failed' };

// Fetched again whenever the zone's updatedAt moves, which a zone:state push brings after every apply; the last list stays shown meanwhile.
@Component({
  selector: 'temp-zone-rule-changes',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (state().kind) {
      @case ('failed') {
        <p class="muted">Could not load this zone's rule changes.</p>
      }
      @case ('loaded') {
        @if (shownChanges().length > 0) {
          <ul class="changes" aria-label="Rule changes">
            @for (change of shownChanges(); track change.id) {
              <li>
                {{ describeRuleChange(change) }},
                {{ change.changedAt | date: 'MMM d, y, HH:mm' }}.
              </li>
            }
          </ul>
        }
      }
    }
  `,
  styles: `
    .changes {
      list-style: none;
      margin: 0.25rem 0 0;
      padding: 0;
      font-size: 0.8rem;
    }
    .muted {
      opacity: 0.7;
      margin: 0.25rem 0 0;
      font-size: 0.8rem;
    }
  `,
})
export class ZoneRuleChanges {
  private readonly api = inject(ApiService);

  readonly zoneId = input.required<string>();
  readonly updatedAt = input.required<string>();

  protected readonly describeRuleChange = describeRuleChange;

  private readonly zoneVersion = computed(() => ({
    zoneId: this.zoneId(),
    updatedAt: this.updatedAt(),
  }));

  protected readonly state = toSignal(
    toObservable(this.zoneVersion).pipe(
      switchMap(({ zoneId }) =>
        this.api.fetchZoneRuleChanges(zoneId, IN_BACKGROUND).pipe(
          map((changes): RuleChangesState => ({ kind: 'loaded', changes })),
          catchError(() => of(FAILED)),
        ),
      ),
    ),
    { initialValue: LOADING },
  );

  protected readonly shownChanges = computed(() => {
    const state = this.state();
    return state.kind === 'loaded'
      ? state.changes.slice(0, RULE_CHANGES_SHOWN)
      : [];
  });
}
