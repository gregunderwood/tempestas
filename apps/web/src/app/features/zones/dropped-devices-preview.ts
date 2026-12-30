import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RelayStatePipe } from '../../shared/relay-state';
import type { DroppedDevicesView } from './dropped-device-words';

@Component({
  selector: 'temp-dropped-devices-preview',
  imports: [RouterLink, RelayStatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="dropped" role="alert">
      <p>
        No longer driven by tempestas: {{ dropped().roleNames }}. When you
        apply:
      </p>
      <ul aria-label="What happens to each relay">
        @for (role of dropped().roles; track role.role) {
          @if (role.relays; as relays) {
            @for (relay of relays; track relay.id) {
              <li>
                {{ relay.name }} ({{ role.label }}),
                {{ relay.isOn | relayState }} now,
                <strong>{{ relay.whatHappens }}</strong>
              </li>
            } @empty {
              <li>{{ role.label }} has no relay in this zone</li>
            }
          } @else {
            <li class="unknown">{{ role.label }}: {{ role.whenUnknown }}</li>
          }
        }
      </ul>
      @if (dropped().switchesBurnerOff) {
        <p>
          The CO₂ generator is also this zone's heat at night. Switching it off
          takes that heat away, unless another heater is wired here.
        </p>
      }
      @if (dropped().leavesHeatOn) {
        <p>
          Heat is left ON so nothing freezes. No rule watches it after this, so
          it runs until somebody changes it or its agent restarts.
        </p>
      }
      <p>
        To keep a device as it is, take it off the rules on the
        <a routerLink="/devices">Devices page</a> first.
      </p>
    </div>
  `,
  styles: `
    .dropped {
      margin: 0 0 0.5rem;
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
    .unknown {
      color: var(--mat-sys-error);
    }
  `,
})
export class DroppedDevicesPreview {
  readonly dropped = input.required<DroppedDevicesView>();
}
