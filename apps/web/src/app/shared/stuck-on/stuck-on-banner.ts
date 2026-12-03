import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import type { SystemStatus } from '@tempestas/domain';
import { summarizeStuckOn } from './stuck-on-summary';

// No hide button: a burner running against its command is never news to put away.
@Component({
  selector: 'temp-stuck-on-banner',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: '../alarm-banner.scss',
  template: `
    @for (line of lines(); track line.key) {
      <div class="banner">
        <span class="banner__mark" aria-hidden="true">&#9888;</span>
        <div class="banner__body">
          <p class="banner__headline" role="alert">{{ line.headline }}</p>
          <p>
            Turned off at {{ line.turnedOffAt | date: 'HH:mm' }}, yet
            {{ line.rise }} and is still climbing, as if it were burning. Its
            relay may have stuck closed: check the burner itself.
          </p>
        </div>
      </div>
    }
  `,
})
export class StuckOnBanner {
  readonly status = input.required<SystemStatus | null>();

  protected readonly lines = computed(() => summarizeStuckOn(this.status()));
}
