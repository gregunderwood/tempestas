import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import type { ZoneFreezeMargin } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { injectLiveSource } from '../../core/live-source';
import { FreezeMarginCard } from './freeze-margin-card';
import {
  refreshAsReadingsArrive,
  refreshWhenADeviceSwitchesOrANodeComesAndGoes,
} from './report-live-refresh';
import { FREEZE_MARGIN_REFRESH_MILLISECONDS } from './report-refresh';
import { hasLoadedNothing, ReportSection } from './report-section';

@Component({
  selector: 'temp-freeze-margin-tab',
  imports: [FreezeMarginCard, ReportSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-report-section
      heading="Freeze margin"
      description="Each night's coldest reading, whether the heat was on at that moment, and the hours below the warning, for every zone with a heater or heat tape."
      subject="freeze margin"
      [state]="state()"
      [isEmpty]="isEmpty()"
      emptyMessage="No zone has a heater or heat tape yet."
      [cards]="zones()"
      [identifyCard]="identifyZone"
      [cardMinimumRem]="cardMinimumRem"
      [placeholderHeightsRem]="placeholderHeightsRem"
    >
      <ng-template #reportCard let-zone>
        <temp-freeze-margin-card [zone]="zone" />
      </ng-template>
    </temp-report-section>
  `,
})
export class FreezeMarginTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchFreezeMargin({}, options),
  );

  protected readonly cardMinimumRem = 40;
  protected readonly placeholderHeightsRem = [30, 30];
  protected readonly identifyZone = (zone: ZoneFreezeMargin): string =>
    zone.zoneId;
  protected readonly state = this.source.sourceState;
  protected readonly zones = computed(
    () => this.source.latest()?.payload.zones ?? [],
  );
  protected readonly isEmpty = computed(() =>
    hasLoadedNothing(this.state(), this.zones()),
  );

  constructor() {
    refreshWhenADeviceSwitchesOrANodeComesAndGoes(this.source);
    refreshAsReadingsArrive(this.source, FREEZE_MARGIN_REFRESH_MILLISECONDS);
  }
}
