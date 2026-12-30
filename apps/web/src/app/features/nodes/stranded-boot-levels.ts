import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { Node } from '@tempestas/domain';
import { listStrandedLevelDifferences } from './node-board-view';

@Component({
  selector: 'temp-stranded-boot-levels',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (hasStrandedLevels()) {
      <div class="caution" role="note">
        <p>
          {{ node().displayName }}’s agent can no longer write the Pi’s boot
          settings, as after a roll back. The Pi keeps the boot levels it was
          last given, whatever is changed or sent from here, until an agent that
          can write them is back and the configuration is sent again.
        </p>
        @if (differences().length > 0) {
          <ul>
            @for (difference of differences(); track difference) {
              <li>{{ difference }}</li>
            }
          </ul>
        }
      </div>
    }
  `,
  styles: `
    .caution {
      color: var(--temp-gauge-orange);
    }
    p,
    ul {
      margin: 0 0 0.5rem;
    }
    ul {
      padding-left: 1.25rem;
    }
  `,
})
export class StrandedBootLevels {
  readonly node = input.required<Node>();

  protected readonly hasStrandedLevels = computed(
    () => this.node().configuration.strandedBootLevels.length > 0,
  );
  protected readonly differences = computed(() =>
    listStrandedLevelDifferences(this.node().configuration),
  );
}
