import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'temp-answer-lost',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="No answer came back" role="alert">
      <p>
        <strong>No answer came back.</strong> The template may have been
        applied, and a device it stops driving may still be running.
      </p>
      <p>
        Close this and read the zone's card. Its last rule change says whether
        the template was applied, and the card names each device that is on, or
        not known to be off, with no rule.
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
  `,
})
export class AnswerLost {}
