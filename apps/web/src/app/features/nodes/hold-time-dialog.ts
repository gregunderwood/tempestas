import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { map } from 'rxjs';
import {
  DEFAULT_DEAD_MAN_S,
  MAX_DEAD_MAN_S,
  MIN_DEAD_MAN_S,
  type Node,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  HOLD_TIME_PROBLEM,
  formatHoldTime,
  readHoldTimeChoice,
  splitHoldTime,
} from './hold-time-words';

export interface HoldTimeDialogData {
  node: Node;
}

export const HOLD_TIME_DIALOG_SIZE = {
  width: '30rem',
  maxWidth: 'calc(100vw - 32px)',
};

@Component({
  selector: 'temp-hold-time-dialog',
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Hold time on {{ node.displayName }}</h2>
    <form
      [formGroup]="form"
      (input)="
        hasUnreadableNumber.set(
          minutesInput.validity.badInput || secondsInput.validity.badInput
        )
      "
      (ngSubmit)="save()"
    >
      <mat-dialog-content>
        <p>
          How long the agent keeps each relay as it is after losing the server.
          Then each one goes to its cut-off level by itself.
        </p>
        <p class="temp-muted">
          Saving sends nothing. The time goes to the agent with its sensor and
          relay lines when its configuration is next sent.
        </p>
        <div class="parts">
          <mat-form-field>
            <mat-label>Minutes</mat-label>
            <input
              #minutesInput
              matInput
              type="number"
              inputmode="numeric"
              min="0"
              formControlName="minutes"
            />
          </mat-form-field>
          <mat-form-field>
            <mat-label>Seconds</mat-label>
            <input
              #secondsInput
              matInput
              type="number"
              inputmode="numeric"
              min="0"
              formControlName="seconds"
            />
          </mat-form-field>
        </div>
        @if (problem(); as shownProblem) {
          <p class="temp-problem" role="alert">{{ shownProblem }}</p>
        } @else {
          <p class="choice" role="status">{{ choiceDescription() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button
          mat-flat-button
          type="submit"
          [disabled]="isSaving() || problem() !== null"
        >
          Save
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    .parts {
      display: flex;
      gap: 0.75rem;
    }
    mat-form-field {
      flex: 1 1 0;
      min-width: 0;
    }
    .temp-muted {
      opacity: 0.7;
    }
    .choice {
      margin: 0 0 1rem;
    }
    .temp-problem {
      margin: 0 0 1rem;
      padding: 0.5rem 0.75rem;
      border-left: 4px solid var(--mat-sys-error);
    }
  `,
})
export class HoldTimeDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<HoldTimeDialog, Node>);
  private readonly dialogInput = inject<HoldTimeDialogData>(MAT_DIALOG_DATA);

  protected readonly node = this.dialogInput.node;
  protected readonly isSaving = signal(false);
  // The browser hands the form an empty value for text it cannot read as a number.
  protected readonly hasUnreadableNumber = signal(false);

  private readonly initialParts = splitHoldTime(
    this.node.configuration.deadMan.chosenS,
  );
  protected readonly form = new FormGroup({
    minutes: new FormControl<number | null>(this.initialParts.minutes),
    seconds: new FormControl<number | null>(this.initialParts.seconds),
  });

  private readonly readableChoice = toSignal(
    this.form.valueChanges.pipe(
      map(() => readHoldTimeChoice(this.form.getRawValue())),
    ),
    { initialValue: readHoldTimeChoice(this.initialParts) },
  );

  private readonly choice = computed(() =>
    this.hasUnreadableNumber()
      ? { problem: HOLD_TIME_PROBLEM }
      : this.readableChoice(),
  );

  protected readonly problem = computed(() => {
    const choice = this.choice();
    return 'problem' in choice ? choice.problem : null;
  });

  protected readonly choiceDescription = computed(() => {
    const choice = this.choice();
    if ('problem' in choice) return '';
    return choice.deadManS === null
      ? `Left blank: the agent’s default of ${formatHoldTime(DEFAULT_DEAD_MAN_S)}. Or choose from ${formatHoldTime(MIN_DEAD_MAN_S)} to ${formatHoldTime(MAX_DEAD_MAN_S)}.`
      : `Holds for ${formatHoldTime(choice.deadManS)}.`;
  });

  save(): void {
    const choice = this.choice();
    if ('problem' in choice) return;
    this.isSaving.set(true);
    this.api.editNode(this.node.id, { deadManS: choice.deadManS }).subscribe({
      next: (saved) => this.dialogRef.close(saved),
      error: () => this.isSaving.set(false),
    });
  }
}
