import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { NodeStatus, type Node } from '@tempestas/domain';

@Component({
  selector: 'temp-replace-node-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p>
      <strong>An agent is already named {{ node().slug }}.</strong> This machine
      would take its place, as when its card was reflashed.
    </p>
    <ul>
      <li>
        <strong>Cut off:</strong> the machine that is {{ node().slug }} now, as
        soon as the new one uses its code. Any relay lines it holds go to their
        failsafe levels.
      </li>
      <li>
        <strong>Kept:</strong> its zone, devices, readings, calibration and
        settings.
      </li>
      <li>
        <strong>Relay lines:</strong> the new machine holds none until you send
        its configuration from its page.
      </li>
      @if (isDisabled()) {
        <li>
          <strong>Still disabled:</strong> {{ node().slug }} is disabled, and
          stays so until you admit it.
        </li>
      }
    </ul>
  `,
  styles: `
    p,
    ul {
      margin: 0 0 0.5rem;
    }
    ul {
      padding-left: 1.25rem;
    }
  `,
})
export class ReplaceNodeNotice {
  readonly node = input.required<Node>();
  protected readonly isDisabled = computed(
    () => this.node().status === NodeStatus.Disabled,
  );
}
