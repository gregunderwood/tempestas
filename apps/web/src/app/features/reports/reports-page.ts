import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { ApiService } from '../../core/api.service';
import { injectLiveSource, type LiveSource } from '../../core/live-source';
import { RealtimeService } from '../../core/realtime.service';
import { openBrowserStorage } from '../../shared/arrange/card-order';
import { Co2EnrichmentCard } from './co2-enrichment-card';
import { EquipmentRuntimeCard } from './equipment-runtime-card';
import { FreezeMarginCard } from './freeze-margin-card';
import { NodeHealthCard } from './node-health-card';
import { StaleSensorPeriodsCard } from './stale-sensor-periods-card';
import { describeStaleSensorHolds } from './stale-sensor-refresh';
import {
  labelPropaneUnit,
  PROPANE_UNITS,
  readSavedPropaneUnit,
  writeSavedPropaneUnit,
  type PropaneUnit,
} from './propane-units';
import { ReportLoadStatus } from './report-load-status';
import {
  CO2_ENRICHMENT_REFRESH_MILLISECONDS,
  findReadingDueARefresh,
  FREEZE_MARGIN_REFRESH_MILLISECONDS,
  TIME_IN_RANGE_REFRESH_MILLISECONDS,
  type ZoneReadingsReport,
} from './report-refresh';
import { TimeInRangeCard } from './time-in-range-card';

@Component({
  selector: 'temp-reports-page',
  imports: [
    MatButtonToggleModule,
    Co2EnrichmentCard,
    EquipmentRuntimeCard,
    FreezeMarginCard,
    NodeHealthCard,
    ReportLoadStatus,
    StaleSensorPeriodsCard,
    TimeInRangeCard,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="equipment-runtime-heading">
      <h2 id="equipment-runtime-heading">Equipment runtime</h2>
      <p class="temp-muted">
        Hours on, starts and the shortest run, per device per day. Many starts
        or very short runs mean short-cycling.
      </p>
      @if (hasPropaneEstimate()) {
        <mat-button-toggle-group
          class="temp-propane-unit"
          aria-label="Propane unit"
          hideSingleSelectionIndicator
          [value]="propaneUnit()"
          (change)="choosePropaneUnit($event.value)"
        >
          @for (unit of propaneUnits; track unit) {
            <mat-button-toggle [value]="unit">{{
              labelPropaneUnit(unit)
            }}</mat-button-toggle>
          }
        </mat-button-toggle-group>
      }
      <temp-report-load-status
        [state]="runtimeState()"
        subject="equipment runtime"
      />
      @if (runtimeState() !== 'loading' && runtimeDevices().length === 0) {
        <p class="temp-muted">No devices yet.</p>
      }
      <div class="temp-card-grid temp-runtime-cards">
        @for (device of runtimeDevices(); track device.deviceId) {
          <temp-equipment-runtime-card
            [device]="device"
            [propaneUnit]="propaneUnit()"
          />
        }
      </div>
    </section>
    <section aria-labelledby="freeze-margin-heading" class="temp-freeze-margin">
      <h2 id="freeze-margin-heading">Freeze margin</h2>
      <p class="temp-muted">
        Each night's coldest reading, whether the heat was on at that moment,
        and the hours below the warning, for every zone with a heater or heat
        tape.
      </p>
      <temp-report-load-status
        [state]="freezeMarginState()"
        subject="freeze margin"
      />
      @if (
        freezeMarginState() !== 'loading' && freezeMarginZones().length === 0
      ) {
        <p class="temp-muted">No zone has a heater or heat tape yet.</p>
      }
      <div class="temp-card-grid temp-freeze-margin-cards">
        @for (zone of freezeMarginZones(); track zone.zoneId) {
          <temp-freeze-margin-card [zone]="zone" />
        }
      </div>
    </section>
    <section aria-labelledby="time-in-range-heading" class="temp-time-in-range">
      <h2 id="time-in-range-heading">Time in range</h2>
      <p class="temp-muted">
        Hours each day and each night spent where the zone's rules are set to
        hold it: below a heat rule's on-setpoint, above the fan's, or between,
        with the night's low and the day's high.
      </p>
      <temp-report-load-status
        [state]="timeInRangeState()"
        subject="time in range"
      />
      @if (
        timeInRangeState() !== 'loading' && timeInRangeZones().length === 0
      ) {
        <p class="temp-muted">No zone has a node yet.</p>
      }
      <div class="temp-card-grid temp-time-in-range-cards">
        @for (zone of timeInRangeZones(); track zone.zoneId) {
          <temp-time-in-range-card [zone]="zone" />
        }
      </div>
    </section>
    <section aria-labelledby="node-health-heading" class="temp-node-health">
      <h2 id="node-health-heading">Node health</h2>
      <p class="temp-muted">
        Per zone, the times its sensors were stale and the rules fell back on
        the role's stale-sensor setting. Per node: gaps in its readings,
        reboots, and agent updates run from the Nodes page.
      </p>
      <temp-report-load-status
        [state]="nodeHealthState()"
        subject="node health"
      />
      @if (nodeHealthReport(); as report) {
        @if (report.nodes.length === 0) {
          <p class="temp-muted">No admitted nodes yet.</p>
        }
        <div class="temp-card-grid temp-node-health-cards">
          @for (zone of report.zones; track zone.zoneId) {
            <temp-stale-sensor-periods-card
              [zone]="zone"
              [days]="report.days"
            />
          }
          @for (node of report.nodes; track node.nodeId) {
            <temp-node-health-card
              [node]="node"
              [days]="report.days"
              [generatedAt]="report.generatedAt"
            />
          }
        </div>
      }
    </section>
    <section
      aria-labelledby="co2-enrichment-heading"
      class="temp-co2-enrichment"
    >
      <h2 id="co2-enrichment-heading">CO₂ enrichment</h2>
      <p class="temp-muted">
        Each day's average CO₂ against the burner rule's target, the hours below
        it, the generator's hours on, and how long the exhaust fan ran while it
        did, for every zone with a CO₂ probe and a CO₂ generator.
      </p>
      <temp-report-load-status
        [state]="co2EnrichmentState()"
        subject="CO₂ enrichment"
      />
      @if (
        co2EnrichmentState() !== 'loading' && co2EnrichmentZones().length === 0
      ) {
        <p class="temp-muted">
          No zone has a CO₂ probe and a CO₂ generator yet.
        </p>
      }
      <div class="temp-card-grid temp-co2-enrichment-cards">
        @for (zone of co2EnrichmentZones(); track zone.zoneId) {
          <temp-co2-enrichment-card [zone]="zone" />
        }
      </div>
    </section>
  `,
  styles: `
    h2 {
      margin: 0 0 0.25rem;
    }
    .temp-propane-unit {
      margin-bottom: 1rem;
    }
    .temp-card-grid {
      display: grid;
      grid-template-columns: repeat(
        auto-fill,
        minmax(min(100%, var(--temp-card-min-width)), 1fr)
      );
      gap: 1rem;
    }
    .temp-runtime-cards {
      --temp-card-min-width: 22rem;
    }
    .temp-freeze-margin-cards,
    .temp-time-in-range-cards {
      --temp-card-min-width: 40rem;
    }
    .temp-node-health-cards {
      --temp-card-min-width: 22rem;
    }
    .temp-co2-enrichment-cards {
      --temp-card-min-width: 36rem;
    }
    .temp-freeze-margin,
    .temp-time-in-range,
    .temp-node-health,
    .temp-co2-enrichment {
      margin-top: 1.5rem;
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class ReportsPage {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly runtimeSource = injectLiveSource((options) =>
    this.api.fetchEquipmentRuntime({}, options),
  );
  private readonly freezeMarginSource = injectLiveSource((options) =>
    this.api.fetchFreezeMargin({}, options),
  );
  private readonly timeInRangeSource = injectLiveSource((options) =>
    this.api.fetchTimeInRange({}, options),
  );
  private readonly nodeHealthSource = injectLiveSource((options) =>
    this.api.fetchNodeHealth({}, options),
  );
  private readonly co2EnrichmentSource = injectLiveSource((options) =>
    this.api.fetchCo2Enrichment({}, options),
  );
  private readonly browserStorage = openBrowserStorage();

  protected readonly propaneUnits = PROPANE_UNITS;
  protected readonly labelPropaneUnit = labelPropaneUnit;
  protected readonly propaneUnit = signal(
    readSavedPropaneUnit(this.browserStorage),
  );
  protected readonly runtimeState = this.runtimeSource.sourceState;
  protected readonly runtimeDevices = computed(
    () => this.runtimeSource.latest()?.payload.devices ?? [],
  );

  protected readonly freezeMarginState = this.freezeMarginSource.sourceState;
  protected readonly freezeMarginZones = computed(
    () => this.freezeMarginSource.latest()?.payload.zones ?? [],
  );

  protected readonly timeInRangeState = this.timeInRangeSource.sourceState;
  protected readonly timeInRangeZones = computed(
    () => this.timeInRangeSource.latest()?.payload.zones ?? [],
  );

  protected readonly nodeHealthState = this.nodeHealthSource.sourceState;
  protected readonly nodeHealthReport = computed(
    () => this.nodeHealthSource.latest()?.payload ?? null,
  );

  protected readonly co2EnrichmentState = this.co2EnrichmentSource.sourceState;
  protected readonly co2EnrichmentZones = computed(
    () => this.co2EnrichmentSource.latest()?.payload.zones ?? [],
  );

  protected readonly hasPropaneEstimate = computed(() =>
    this.runtimeDevices().some((device) => device.totalPropaneLitres !== null),
  );

  constructor() {
    this.refreshWhenADeviceSwitchesOrANodeComesAndGoes();
    this.refreshAsReadingsArrive(
      this.freezeMarginSource,
      FREEZE_MARGIN_REFRESH_MILLISECONDS,
    );
    this.refreshAsReadingsArrive(
      this.timeInRangeSource,
      TIME_IN_RANGE_REFRESH_MILLISECONDS,
    );
    this.refreshNodeHealthWhenANodeChanges();
    this.refreshNodeHealthWhenSensorsGoStaleOrRecover();
    this.refreshAsReadingsArrive(
      this.co2EnrichmentSource,
      CO2_ENRICHMENT_REFRESH_MILLISECONDS,
    );
  }

  protected choosePropaneUnit(unit: PropaneUnit): void {
    this.propaneUnit.set(unit);
    writeSavedPropaneUnit(this.browserStorage, unit);
  }

  private refreshWhenADeviceSwitchesOrANodeComesAndGoes(): void {
    const devicePushesAtStart = this.realtime.devicePushes();
    const nodePushesAtStart = this.realtime.nodePushes();
    effect(() => {
      const hasDevicePush =
        this.realtime.devicePushes() !== devicePushesAtStart;
      const hasNodePush = this.realtime.nodePushes() !== nodePushesAtStart;
      if (!hasDevicePush && !hasNodePush) return;
      untracked(() => {
        this.runtimeSource.refresh();
        this.freezeMarginSource.refresh();
      });
    });
  }

  // A node going quiet, coming back or rebooting announces itself, so its pushes are enough.
  private refreshNodeHealthWhenANodeChanges(): void {
    const nodePushesAtStart = this.realtime.nodePushes();
    effect(() => {
      if (this.realtime.nodePushes() === nodePushesAtStart) return;
      untracked(() => this.nodeHealthSource.refresh());
    });
  }

  // The leader writes a period before it publishes the cycle that shows it, so the refetch finds the row.
  private refreshNodeHealthWhenSensorsGoStaleOrRecover(): void {
    let lastStaleSensorHolds = describeStaleSensorHolds(
      this.realtime.latestRulesCycle(),
    );
    effect(() => {
      const staleSensorHolds = describeStaleSensorHolds(
        this.realtime.latestRulesCycle(),
      );
      if (staleSensorHolds === lastStaleSensorHolds) return;
      lastStaleSensorHolds = staleSensorHolds;
      untracked(() => this.nodeHealthSource.refresh());
    });
  }

  // The running period moves with every reading, with nothing switching.
  private refreshAsReadingsArrive(
    source: LiveSource<ZoneReadingsReport>,
    refreshMilliseconds: number,
  ): void {
    let refreshedForReadingAtMs = 0;
    effect(() => {
      const report = source.latest()?.payload;
      if (!report) return;
      const dueReadingMs = findReadingDueARefresh(
        report,
        Object.values(this.realtime.readings()),
        refreshedForReadingAtMs,
        refreshMilliseconds,
      );
      if (dueReadingMs === null) return;
      refreshedForReadingAtMs = dueReadingMs;
      untracked(() => source.refresh());
    });
  }
}
