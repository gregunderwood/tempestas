import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { ApiService } from '../../core/api.service';
import { refreshAfterSuccess } from '../../core/refresh-after-success';
import { injectLiveDevices } from '../../core/live-devices';
import { RealtimeService } from '../../core/realtime.service';
import { injectServerNow } from '../../core/server-now';
import type { Device } from '@tempestas/domain';
import { FollowerNotice } from '../../shared/follower-notice';
import { isFollowing } from '../../shared/leadership';
import { RelayStatePipe } from '../../shared/relay-state';
import { formatDuration } from '../zones/zone-words';
import { secondsUntilRestart } from './device-hold';
import {
  DEVICE_FORM_DIALOG_SIZE,
  DeviceFormDialog,
  type DeviceFormDialogData,
} from './device-form-dialog';

const CLOCK_TICK_MILLISECONDS = 1_000;

// No force-on here: it bypasses the burner's anti-short-cycle interlock.
@Component({
  selector: 'temp-devices-page',
  imports: [
    FollowerNotice,
    MatCardModule,
    MatButtonModule,
    MatSlideToggleModule,
    RelayStatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <temp-follower-notice />
    @if (!isFollower()) {
      <div class="temp-toolbar">
        <button mat-flat-button (click)="openForm(null)">Add device</button>
      </div>
    }
    <div aria-live="polite">
      @switch (sourceState()) {
        @case ('failed') {
          <p class="temp-alert">Could not load the devices.</p>
        }
        @case ('out-of-date') {
          <p class="temp-alert">
            Could not refresh the devices; the states below may be out of date.
          </p>
        }
      }
    </div>
    <div class="temp-cards">
      @for (device of devices(); track device.id) {
        <mat-card appearance="outlined">
          <mat-card-header>
            <mat-card-title>{{ device.name }}</mat-card-title>
            <mat-card-subtitle
              >{{ device.nodeId }} · pin {{ device.gpio }}</mat-card-subtitle
            >
          </mat-card-header>
          <mat-card-content>
            <p>
              <strong>{{ device.isOn | relayState }}</strong>
            </p>
            @if (secondsUntilRestart(device, now()); as seconds) {
              <p class="temp-muted">
                can restart in {{ formatDuration(seconds) }}
              </p>
            }
            <mat-slide-toggle
              [checked]="device.rulesEnabled"
              [disabled]="isFollower()"
              (change)="setRulesEnabled(device, $event.checked)"
            >
              Automation
            </mat-slide-toggle>
          </mat-card-content>
          @if (!isFollower()) {
            <mat-card-actions>
              <button
                mat-button
                [disabled]="device.isOn"
                (click)="turnOn(device)"
              >
                Turn on
              </button>
              <button
                mat-button
                [disabled]="!device.isOn"
                (click)="turnOff(device)"
              >
                Turn off
              </button>
              <button mat-button (click)="openForm(device)">Edit</button>
            </mat-card-actions>
          }
        </mat-card>
      }
    </div>
  `,
  styles: `
    .temp-toolbar {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 1rem;
    }
    .temp-cards {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(14rem, 100%), 1fr));
      gap: 1rem;
    }
    .temp-alert {
      color: var(--temp-gauge-red);
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
  `,
})
export class DevicesPage {
  private readonly api = inject(ApiService);
  private readonly dialog = inject(MatDialog);
  private readonly liveDevices = injectLiveDevices();
  protected readonly devices = this.liveDevices.devices;
  protected readonly sourceState = this.liveDevices.sourceState;
  private readonly realtime = inject(RealtimeService);
  protected readonly isFollower = computed(() =>
    isFollowing(this.realtime.status()),
  );
  protected readonly now = injectServerNow(CLOCK_TICK_MILLISECONDS);
  protected readonly formatDuration = formatDuration;
  protected readonly secondsUntilRestart = secondsUntilRestart;

  protected turnOn(device: Device): void {
    refreshAfterSuccess(this.api.turnOn(device.id), () => this.refresh());
  }

  protected turnOff(device: Device): void {
    refreshAfterSuccess(this.api.turnOff(device.id), () => this.refresh());
  }

  protected setRulesEnabled(device: Device, rulesEnabled: boolean): void {
    this.api
      .setRulesEnabled(device.id, rulesEnabled)
      .subscribe({ next: () => this.refresh(), error: () => this.refresh() });
  }

  protected openForm(device: Device | null): void {
    const data: DeviceFormDialogData = { device, devices: this.devices() };
    this.dialog
      .open<DeviceFormDialog, DeviceFormDialogData, Device>(DeviceFormDialog, {
        ...DEVICE_FORM_DIALOG_SIZE,
        data,
      })
      .afterClosed()
      .subscribe((saved) => {
        if (saved) this.refresh();
      });
  }

  private refresh(): void {
    this.liveDevices.refresh();
  }
}
