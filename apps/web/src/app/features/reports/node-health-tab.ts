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
      heading="Node health"
      description="Per zone, the times its sensors were stale and the rules fell back on the role's stale-sensor setting. Per node: gaps in its readings, reboots, and agent updates run from the Nodes page."
      subject="node health"
      [state]="state()"
      [isEmpty]="hasNoAdmittedNodes()"
      emptyMessage="No admitted nodes yet."
      cardMinWidth="22rem"
    >
      @if (report(); as report) {
        @for (zone of report.zones; track zone.zoneId) {
          <temp-stale-sensor-periods-card [zone]="zone" [days]="report.days" />
        }
        @for (node of report.nodes; track node.nodeId) {
          <temp-node-health-card
            [node]="node"
            [days]="report.days"
            [generatedAt]="report.generatedAt"
          />
        }
      }
    </temp-report-section>
  `,
})
export class NodeHealthTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchNodeHealth({}, options),
  );

  protected readonly state = this.source.sourceState;
  protected readonly report = computed(
    () => this.source.latest()?.payload ?? null,
  );
  protected readonly hasNoAdmittedNodes = computed(
    () => this.report()?.nodes.length === 0,
  );

  constructor() {
    refreshWhenANodeChanges(this.source);
    refreshWhenSensorsGoStaleOrRecover(this.source);
  }
}
