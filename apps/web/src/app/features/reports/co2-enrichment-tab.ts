import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import type { ZoneCo2Enrichment } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { injectLiveSource } from '../../core/live-source';
import { Co2EnrichmentCard } from './co2-enrichment-card';
import { refreshAsReadingsArrive } from './report-live-refresh';
import { CO2_ENRICHMENT_REFRESH_MILLISECONDS } from './report-refresh';
import { hasLoadedNothing, ReportSection } from './report-section';

@Component({
  selector: 'temp-co2-enrichment-tab',
  imports: [Co2EnrichmentCard, ReportSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-report-section
      heading="CO₂ enrichment"
      description="Each day's average CO₂ against the burner rule's target, the hours below it, the generator's hours on, and how long the exhaust fan ran while it did, for every zone with a CO₂ probe and a CO₂ generator."
      subject="CO₂ enrichment"
      [state]="state()"
      [isEmpty]="isEmpty()"
      emptyMessage="No zone has a CO₂ probe and a CO₂ generator yet."
      [cards]="zones()"
      [identifyCard]="identifyZone"
      [cardMinimumRem]="cardMinimumRem"
      [placeholderHeightsRem]="placeholderHeightsRem"
    >
      <ng-template #reportCard let-zone>
        <temp-co2-enrichment-card [zone]="zone" />
      </ng-template>
    </temp-report-section>
  `,
})
export class Co2EnrichmentTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchCo2Enrichment({}, options),
  );

  protected readonly cardMinimumRem = 36;
  protected readonly placeholderHeightsRem = [30];
  protected readonly identifyZone = (zone: ZoneCo2Enrichment): string =>
    zone.zoneId;
  protected readonly state = this.source.sourceState;
  protected readonly zones = computed(
    () => this.source.latest()?.payload.zones ?? [],
  );
  protected readonly isEmpty = computed(() =>
    hasLoadedNothing(this.state(), this.zones()),
  );

  constructor() {
    refreshAsReadingsArrive(this.source, CO2_ENRICHMENT_REFRESH_MILLISECONDS);
  }
}
