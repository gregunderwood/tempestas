import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { catchError, EMPTY, map } from 'rxjs';
import { deriveZoneSlug, type Zone } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  describeNewZoneProblem,
  listTimezoneNames,
  readCreateZonePayload,
} from './new-zone-form';

export const NEW_ZONE_DIALOG_SIZE = {
  width: '34rem',
  maxWidth: 'calc(100vw - 32px)',
};

@Component({
  selector: 'temp-new-zone-dialog',
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>New zone</h2>
    <form [formGroup]="form" (ngSubmit)="create()">
      <mat-dialog-content>
        <p class="temp-muted">
          Every rule starts off, so the zone drives nothing until its rules are
          turned on.
        </p>

        <mat-form-field>
          <mat-label>Name</mat-label>
          <input matInput formControlName="displayName" />
        </mat-form-field>

        <mat-form-field>
          <mat-label>Slug</mat-label>
          <input matInput formControlName="slug" (input)="keepTypedSlug()" />
          <mat-hint>Made from the name; it names the zone in the API.</mat-hint>
        </mat-form-field>

        <mat-form-field>
          <mat-label>Timezone</mat-label>
          <input
            matInput
            formControlName="timezone"
            list="temp-timezone-names"
            autocomplete="off"
          />
          <datalist id="temp-timezone-names">
            @for (name of timezoneNames; track name) {
              <option [value]="name"></option>
            }
          </datalist>
          <mat-hint>The server's own, unless the zone is elsewhere.</mat-hint>
        </mat-form-field>

        @if (problem(); as shownProblem) {
          <p class="temp-problem" role="alert">{{ shownProblem }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button
          mat-flat-button
          type="submit"
          [disabled]="isSaving() || problem() !== null"
        >
          Create
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-dialog-content {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    mat-form-field {
      width: 100%;
    }
    .temp-muted {
      opacity: 0.7;
    }
    .temp-problem {
      margin: 0 0 1rem;
      padding: 0.5rem 0.75rem;
      border-left: 4px solid var(--mat-sys-error);
    }
  `,
})
export class NewZoneDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<NewZoneDialog, Zone>);

  protected readonly timezoneNames = listTimezoneNames();
  protected readonly isSaving = signal(false);
  private isSlugTyped = false;

  protected readonly form = new FormGroup({
    displayName: new FormControl('', { nonNullable: true }),
    slug: new FormControl('', { nonNullable: true }),
    timezone: new FormControl('', { nonNullable: true }),
  });

  private readonly formValue = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );

  protected readonly problem = computed(() =>
    describeNewZoneProblem(this.formValue()),
  );

  constructor() {
    this.fillSlugFromName();
    this.startOnServerTimezone();
  }

  protected keepTypedSlug(): void {
    this.isSlugTyped = true;
  }

  create(): void {
    if (this.problem() !== null) return;
    this.isSaving.set(true);
    this.api
      .createZone(readCreateZonePayload(this.form.getRawValue()))
      .subscribe({
        next: (created) => this.dialogRef.close(created),
        error: () => this.isSaving.set(false),
      });
  }

  private fillSlugFromName(): void {
    this.form.controls.displayName.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe((displayName) => {
        if (this.isSlugTyped) return;
        this.form.controls.slug.setValue(deriveZoneSlug(displayName));
      });
  }

  // Left for the person to fill if the server cannot say; nothing is guessed from the browser.
  private startOnServerTimezone(): void {
    this.api
      .fetchNewZoneDefaults()
      .pipe(
        catchError(() => EMPTY),
        takeUntilDestroyed(),
      )
      .subscribe((defaults) => {
        if (this.form.controls.timezone.value !== '') return;
        this.form.controls.timezone.setValue(defaults.timezone);
      });
  }
}
