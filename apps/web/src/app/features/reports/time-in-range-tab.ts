import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { ApiService } from '../../core/api.service';
import { injectLiveSource } from '../../core/live-source';
import { refreshAsReadingsArrive } from './report-live-refresh';
import { TIME_IN_RANGE_REFRESH_MILLISECONDS } from './report-refresh';
import { hasLoadedNothing, ReportSection } from './report-section';
import { TimeInRangeCard } from './time-in-range-card';

@Component({
  selector: 'temp-time-in-range-tab',
  imports: [ReportSection, TimeInRangeCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-report-section
      heading="Time in range"
      description="Hours each day and each night spent where the zone's rules are set to hold it: below a heat rule's on-setpoint, above the fan's, or between, with the night's low and the day's high."
      subject="time in range"
      [state]="state()"
      [isEmpty]="isEmpty()"
      emptyMessage="No zone has a node yet."
      cardMinWidth="40rem"
    >
      @for (zone of zones(); track zone.zoneId) {
        <temp-time-in-range-card [zone]="zone" />
      }
    </temp-report-section>
  `,
})
export class TimeInRangeTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchTimeInRange({}, options),
  );

  protected readonly state = this.source.sourceState;
  protected readonly zones = computed(
    () => this.source.latest()?.payload.zones ?? [],
  );
  protected readonly isEmpty = computed(() =>
    hasLoadedNothing(this.state(), this.zones()),
  );

  constructor() {
    refreshAsReadingsArrive(this.source, TIME_IN_RANGE_REFRESH_MILLISECONDS);
  }
}
