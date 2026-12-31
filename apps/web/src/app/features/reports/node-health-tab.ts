import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { ApiService } from '../../core/api.service';
import { injectLiveSource } from '../../core/live-source';
import { NodeHealthCard } from './node-health-card';
import {
  identifyNodeHealthCard,
  listNodeHealthCards,
} from './node-health-cards';
import {
  refreshWhenANodeChanges,
  refreshWhenSensorsGoStaleOrRecover,
} from './report-live-refresh';
import { ReportSection } from './report-section';
import { StaleSensorPeriodsCard } from './stale-sensor-periods-card';

@Component({
  selector: 'temp-node-health-tab',
  imports: [NodeHealthCard, ReportSection, StaleSensorPeriodsCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-report-section
      heading="Agent health"
      description="Per zone, the times its sensors were stale and the rules fell back on the role's stale-sensor setting. Per agent: gaps in its readings, reboots, and updates run from the Hardware page."
      subject="agent health"
      [state]="state()"
      [isEmpty]="hasNoAdmittedNodes()"
      emptyMessage="No admitted agents yet."
      [cards]="cards()"
      [identifyCard]="identifyCard"
      [cardMinimumRem]="cardMinimumRem"
      [placeholderHeightsRem]="placeholderHeightsRem"
    >
      <ng-template #reportCard let-card>
        @if (report(); as report) {
          @switch (card.kind) {
            @case ('zone') {
              <temp-stale-sensor-periods-card
                [zone]="card.zone"
                [days]="report.days"
              />
            }
            @case ('node') {
              <temp-node-health-card
                [node]="card.node"
                [days]="report.days"
                [generatedAt]="report.generatedAt"
              />
            }
          }
        }
      </ng-template>
    </temp-report-section>
  `,
})
export class NodeHealthTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchNodeHealth({}, options),
  );

  protected readonly cardMinimumRem = 22;
  protected readonly placeholderHeightsRem = [14, 20, 20];
  protected readonly identifyCard = identifyNodeHealthCard;
  protected readonly state = this.source.sourceState;
  protected readonly report = computed(
    () => this.source.latest()?.payload ?? null,
  );
  protected readonly cards = computed(() => listNodeHealthCards(this.report()));
  protected readonly hasNoAdmittedNodes = computed(
    () => this.report()?.nodes.length === 0,
  );

  constructor() {
    refreshWhenANodeChanges(this.source);
    refreshWhenSensorsGoStaleOrRecover(this.source);
  }
}
