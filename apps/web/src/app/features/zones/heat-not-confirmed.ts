import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { HeatNotConfirmedOnDetails } from '@tempestas/domain';
import { labelDroppedDevice } from './dropped-device-words';

@Component({
  selector: 'temp-heat-not-confirmed',
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Why it was not applied" role="alert">
      <p>
        <strong>Not applied.</strong> This template stops driving heat that is
        not confirmed on, and heat left off could let things freeze:
      </p>
      <ul>
        @for (device of heat().devices; track device.deviceId) {
          <li>
            <strong>{{ label(device) }}</strong
            >: {{ device.reason }}.
            @if (device.canTurnOnAt) {
              It can come on from {{ device.canTurnOnAt | date: 'HH:mm:ss' }}.
            }
          </li>
        }
      </ul>
      @if (heat().switchedOn.length > 0) {
        <p>
          Switched on before that, and driven by the zone's rules again:
          {{ heat().switchedOn.join(', ') }}.
        </p>
      }
      <p>
        The zone keeps its rules, and they still look after its heat. Try again
        once the heat can come on, or take the device off the rules on the
        <a routerLink="/devices">Devices page</a>.
      </p>
    </section>
  `,
  styles: `
    section {
      padding: 0.5rem 0.75rem;
      border-left: 4px solid var(--mat-sys-error);
    }
    p {
      margin: 0 0 0.5rem;
    }
    ul {
      margin: 0 0 0.5rem;
      padding-left: 1.25rem;
    }
  `,
})
export class HeatNotConfirmed {
  readonly heat = input.required<HeatNotConfirmedOnDetails>();
  protected readonly label = labelDroppedDevice;
}
