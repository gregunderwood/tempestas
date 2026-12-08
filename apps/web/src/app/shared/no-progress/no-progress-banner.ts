import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import type { SystemStatus } from '@tempestas/domain';
import { summarizeNoProgress } from './no-progress-summary';

// No hide button: a burner that runs without heating is the night's frost warning.
@Component({
  selector: 'temp-no-progress-banner',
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
            On since {{ line.turnedOnAt | date: 'HH:mm' }}, yet
            {{ line.change }} in the minutes since its output should have shown.
            Its flame may be out, a door left open, or the cold more than it can
            make up: check the burner itself.
          </p>
        </div>
      </div>
    }
  `,
})
export class NoProgressBanner {
  readonly status = input.required<SystemStatus | null>();

  protected readonly lines = computed(() => summarizeNoProgress(this.status()));
}
