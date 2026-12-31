import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { DroppedDevice } from '@tempestas/domain';
import { describeOutcome, labelDroppedDevice } from './dropped-device-words';

@Component({
  selector: 'temp-dropped-devices-outcome',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="What happened to each device" role="status">
      <p>Applied. What it stopped driving:</p>
      <ul>
        @for (device of devices(); track device.deviceId) {
          <li [class.unconfirmed]="device.outcome === 'not-confirmed-off'">
            <strong>{{ label(device) }}</strong
            >: {{ describe(device) }}
          </li>
        }
      </ul>
      @if (hasUnconfirmed()) {
        <p class="unconfirmed">
          Go and check each device that is not confirmed off. The zone's card
          names it only while it is on or its agent is offline.
        </p>
      }
      <p>
        No rule drives these now. Switch one on the
        <a routerLink="/devices">Devices page</a>.
      </p>
    </section>
  `,
  styles: `
    p {
      margin: 0 0 0.5rem;
    }
    ul {
      display: grid;
      gap: 0.5rem;
      margin: 0 0 0.5rem;
      padding-left: 1.25rem;
    }
    .unconfirmed {
      color: var(--mat-sys-error);
    }
  `,
})
export class DroppedDevicesOutcome {
  readonly devices = input.required<DroppedDevice[]>();
  protected readonly label = labelDroppedDevice;
  protected readonly describe = describeOutcome;

  protected hasUnconfirmed(): boolean {
    return this.devices().some(
      ({ outcome }) => outcome === 'not-confirmed-off',
    );
  }
}
