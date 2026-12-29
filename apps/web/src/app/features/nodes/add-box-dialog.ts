import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { map } from 'rxjs';
import {
  BoxKind,
  type AddedBox,
  type BoxKindOffer,
  type Node,
  type WaitingBox,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  findJoinProgress,
  formatClockTime,
  readCommandBeforeCode,
  type JoinProgress,
} from './add-box-view';
import { ReplaceNodeNotice } from './replace-node-notice';

export const ADD_BOX_DIALOG_SIZE = {
  width: '38rem',
  maxWidth: 'calc(100vw - 32px)',
};

export interface AddBoxDialogData {
  offers: Signal<BoxKindOffer[]>;
  waitingBoxes: Signal<WaitingBox[]>;
  nodes: Signal<Node[]>;
}

@Component({
  selector: 'temp-add-box-dialog',
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatRadioModule,
    ReplaceNodeNotice,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (added(); as addedBox) {
      <h2 mat-dialog-title>{{ addedBox.box.name }}</h2>
      <mat-dialog-content aria-live="polite">
        @switch (progress()) {
          @case ('awaiting-command') {
            <p>
              Sign in to the new box over SSH, on the same LAN as this leader,
              then paste this and press Enter. Anyone on the LAN who sees it can
              use it, so do not share it.
            </p>
            <pre
              class="temp-command">{{ readCommandBeforeCode(addedBox) }}<span class="temp-code">{{ addedBox.code }}</span></pre>
            <button mat-stroked-button (click)="copy(addedBox.command)">
              {{ isCopied() ? 'Copied' : 'Copy command' }}
            </button>
            <p class="temp-muted">
              The code works once, until {{ readExpiry(addedBox) }}. It is shown
              only here: once this is closed, a new one means cancelling the box
              and adding it again.
            </p>
          }
          @case ('awaiting-hello') {
            <p>
              {{ addedBox.box.name }} used its code and has its broker login.
              Waiting for its first hello.
              @if (addedBox.box.replacesNode) {
                The box it replaces is cut off.
              }
            </p>
            <p>
              If you have not run the command yet, someone else used its code:
              cancel this box.
            </p>
          }
          @case ('joined') {
            @if (addedBox.box.replacesNode) {
              <p>
                {{ addedBox.box.name }} joined in place of the old box, with its
                zone, devices and settings. It holds no relay lines: send its
                configuration from its page.
              </p>
            } @else {
              <p>
                {{ addedBox.box.name }} joined. It is admitted, with no zone and
                no relay lines: choose those on its page.
              </p>
            }
          }
          @case ('name-taken') {
            <p>
              A box already said hello as {{ addedBox.box.name }}, so this code
              no longer works. That box is not admitted: check its card.
            </p>
          }
          @case ('ended') {
            <p>
              This code no longer works: it expired, was cancelled, or was used
              by a box that never connected. Add the box again for a new one.
            </p>
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        @if (canCancel()) {
          <button mat-button [disabled]="isBusy()" (click)="cancel(addedBox)">
            Cancel this box
          </button>
        }
        <button mat-flat-button mat-dialog-close>Done</button>
      </mat-dialog-actions>
    } @else {
      <h2 mat-dialog-title>Add box</h2>
      <form [formGroup]="form" (ngSubmit)="add()">
        <mat-dialog-content>
          <mat-form-field>
            <mat-label>Name</mat-label>
            <input matInput formControlName="name" autocomplete="off" />
            <mat-hint
              >Lower-case letters, digits and -, such as bench-box.</mat-hint
            >
          </mat-form-field>
          @if (replacedNode(); as node) {
            <section class="temp-replace" aria-live="polite">
              <temp-replace-node-notice [node]="node" />
              <mat-checkbox
                [checked]="isReplacementConfirmed()"
                (change)="confirmReplacing($event.checked ? node.slug : null)"
                >Replace {{ node.slug }} with this box</mat-checkbox
              >
            </section>
          }
          <mat-radio-group formControlName="kind" aria-label="Kind of box">
            @for (offer of data.offers(); track offer.kind) {
              <div class="temp-kind">
                <mat-radio-button
                  [value]="offer.kind"
                  [disabled]="offer.unavailableReason !== null"
                  >{{ offer.label }}</mat-radio-button
                >
                @if (offer.unavailableReason; as reason) {
                  <p class="temp-muted temp-kind-reason">{{ reason }}</p>
                }
              </div>
            }
          </mat-radio-group>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-button type="button" mat-dialog-close>Close</button>
          <button mat-flat-button type="submit" [disabled]="!canAdd()">
            Make its command
          </button>
        </mat-dialog-actions>
      </form>
    }
  `,
  styles: `
    mat-form-field {
      width: 100%;
      margin-bottom: 1rem;
    }
    .temp-replace {
      margin-bottom: 1rem;
      padding: 0.75rem;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 4px;
    }
    .temp-kind-reason {
      margin: 0 0 0.5rem 2.5rem;
    }
    .temp-muted {
      opacity: 0.7;
      font-size: 0.85rem;
    }
    .temp-command {
      margin: 0 0 0.75rem;
      padding: 0.75rem;
      border-radius: 4px;
      background: var(--mat-sys-surface-container-high);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .temp-code {
      white-space: nowrap;
    }
  `,
})
export class AddBoxDialog {
  private readonly api = inject(ApiService);
  private readonly clipboard = inject(Clipboard);
  private readonly dialogRef = inject(MatDialogRef<AddBoxDialog>);
  protected readonly data = inject<AddBoxDialogData>(MAT_DIALOG_DATA);

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    kind: new FormControl(BoxKind.Agent, { nonNullable: true }),
  });
  private readonly name = toSignal(
    this.form.controls.name.valueChanges.pipe(map((name) => name.trim())),
    { initialValue: '' },
  );
  protected readonly replacedNode = computed(() =>
    this.data.nodes().find((node) => node.slug === this.name()),
  );
  private readonly nameConfirmedToReplace = signal<string | null>(null);
  protected readonly isReplacementConfirmed = computed(
    () => this.nameConfirmedToReplace() === this.name(),
  );
  protected readonly canAdd = computed(
    () =>
      !this.isBusy() &&
      this.name() !== '' &&
      (this.replacedNode() === undefined || this.isReplacementConfirmed()),
  );
  protected readonly isBusy = signal(false);
  protected readonly isCopied = signal(false);
  protected readonly added = signal<AddedBox | null>(null);
  protected readonly readCommandBeforeCode = readCommandBeforeCode;
  private readonly lastListed = signal<WaitingBox | null>(null);

  protected readonly progress = computed<JoinProgress | null>(() => {
    const added = this.added();
    return (
      added &&
      findJoinProgress({
        added,
        waitingBoxes: this.data.waitingBoxes(),
        nodes: this.data.nodes(),
        lastListed: this.lastListed(),
      })
    );
  });
  protected readonly canCancel = computed(
    () =>
      this.progress() === 'awaiting-command' ||
      this.progress() === 'awaiting-hello',
  );

  constructor() {
    effect(() => {
      const addedId = this.added()?.box.id;
      const listed = this.data.waitingBoxes().find(({ id }) => id === addedId);
      if (listed !== undefined) this.lastListed.set(listed);
    });
  }

  protected readExpiry({ box }: AddedBox): string {
    return formatClockTime(box.expiresAt);
  }

  protected copy(command: string): void {
    this.isCopied.set(this.clipboard.copy(command));
  }

  protected confirmReplacing(nodeName: string | null): void {
    this.nameConfirmedToReplace.set(nodeName);
  }

  protected add(): void {
    if (!this.canAdd()) return;
    this.isBusy.set(true);
    const { kind } = this.form.getRawValue();
    const replacesNode = this.replacedNode() !== undefined;
    this.api.addBox({ name: this.name(), kind, replacesNode }).subscribe({
      next: (added) => this.showCommand(added),
      error: () => this.isBusy.set(false),
    });
  }

  protected cancel({ box }: AddedBox): void {
    this.isBusy.set(true);
    this.api.cancelBox(box.id).subscribe({
      next: () => this.dialogRef.close(),
      error: () => this.isBusy.set(false),
    });
  }

  // A stray click outside must not lose a code that is shown once.
  private showCommand(added: AddedBox): void {
    this.dialogRef.disableClose = true;
    this.isBusy.set(false);
    this.added.set(added);
  }
}
