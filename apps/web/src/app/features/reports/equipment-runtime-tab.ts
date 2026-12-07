import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import type { DeviceRuntime } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { injectLiveSource } from '../../core/live-source';
import { openBrowserStorage } from '../../shared/arrange/card-order';
import { EquipmentRuntimeCard } from './equipment-runtime-card';
import {
  labelPropaneUnit,
  PROPANE_UNITS,
  readSavedPropaneUnit,
  writeSavedPropaneUnit,
  type PropaneUnit,
} from './propane-units';
import { refreshWhenADeviceSwitchesOrANodeComesAndGoes } from './report-live-refresh';
import { hasLoadedNothing, ReportSection } from './report-section';

@Component({
  selector: 'temp-equipment-runtime-tab',
  imports: [MatButtonToggleModule, EquipmentRuntimeCard, ReportSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-report-section
      heading="Equipment runtime"
      description="Hours on, starts and the shortest run, per device per day. Many starts or very short runs mean short-cycling."
      subject="equipment runtime"
      [state]="state()"
      [isEmpty]="isEmpty()"
      emptyMessage="No devices yet."
      [cards]="devices()"
      [identifyCard]="identifyDevice"
      [cardMinimumRem]="cardMinimumRem"
      [placeholderHeightsRem]="placeholderHeightsRem"
    >
      @if (hasPropaneEstimate()) {
        <mat-button-toggle-group
          tempReportControls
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
      <ng-template #reportCard let-device>
        <temp-equipment-runtime-card
          [device]="device"
          [propaneUnit]="propaneUnit()"
        />
      </ng-template>
    </temp-report-section>
  `,
  styles: `
    .temp-propane-unit {
      margin-bottom: 1rem;
    }
  `,
})
export class EquipmentRuntimeTab {
  private readonly api = inject(ApiService);
  private readonly source = injectLiveSource((options) =>
    this.api.fetchEquipmentRuntime({}, options),
  );
  private readonly browserStorage = openBrowserStorage();

  protected readonly cardMinimumRem = 22;
  protected readonly placeholderHeightsRem = [22, 26, 22, 26];
  protected readonly identifyDevice = (device: DeviceRuntime): string =>
    device.deviceId;
  protected readonly propaneUnits = PROPANE_UNITS;
  protected readonly labelPropaneUnit = labelPropaneUnit;
  protected readonly propaneUnit = signal(
    readSavedPropaneUnit(this.browserStorage),
  );
  protected readonly state = this.source.sourceState;
  protected readonly devices = computed(
    () => this.source.latest()?.payload.devices ?? [],
  );
  protected readonly isEmpty = computed(() =>
    hasLoadedNothing(this.state(), this.devices()),
  );
  protected readonly hasPropaneEstimate = computed(() =>
    this.devices().some((device) => device.totalPropaneLitres !== null),
  );

  constructor() {
    refreshWhenADeviceSwitchesOrANodeComesAndGoes(this.source);
  }

  protected choosePropaneUnit(unit: PropaneUnit): void {
    this.propaneUnit.set(unit);
    writeSavedPropaneUnit(this.browserStorage, unit);
  }
}
