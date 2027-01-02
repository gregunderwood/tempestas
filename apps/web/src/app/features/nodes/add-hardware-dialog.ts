import { Clipboard } from '@angular/cdk/clipboard';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injector,
  signal,
  viewChild,
  type ElementRef,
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
  MachineKind,
  type AddedMachine,
  type MachineKindOffer,
  type Node,
  type WaitingMachine,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  findFirstAvailableKind,
  findJoinProgress,
  formatClockTime,
  HARDWARE_CHOICES,
  listOffersOfType,
  readCommandBeforeCode,
  type HardwareChoice,
  type JoinProgress,
} from './add-hardware-view';
import { ReplaceNodeNotice } from './replace-node-notice';

export const ADD_HARDWARE_DIALOG_SIZE = {
  width: '38rem',
  maxWidth: 'calc(100vw - 32px)',
};

export interface AddHardwareDialogData {
  offers: Signal<MachineKindOffer[]>;
  waitingMachines: Signal<WaitingMachine[]>;
  nodes: Signal<Node[]>;
}

@Component({
  selector: 'temp-add-hardware-dialog',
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
    @if (added(); as addedMachine) {
      <h2 mat-dialog-title>{{ addedMachine.machine.name }}</h2>
      <mat-dialog-content aria-live="polite">
        @switch (progress()) {
          @case ('awaiting-command') {
            <p>
              Sign in to the new machine over SSH, on the same LAN as this
              leader, then paste this and press Enter. Anyone on the LAN who
              sees it can use it, so do not share it.
            </p>
            <pre
              class="temp-command">{{ readCommandBeforeCode(addedMachine) }}<span class="temp-code">{{ addedMachine.code }}</span></pre>
            <button mat-stroked-button (click)="copy(addedMachine.command)">
              {{ isCopied() ? 'Copied' : 'Copy command' }}
            </button>
            <p class="temp-muted">
              The code works once, until {{ readExpiry(addedMachine) }}. It is
              shown only here: once this is closed, a new one means cancelling
              this one and adding it again.
            </p>
          }
          @case ('awaiting-hello') {
            <p>
              {{ addedMachine.machine.name }} used its code and has its broker
              login. Waiting for its first hello.
              @if (addedMachine.machine.replacesNode) {
                The machine it replaces is cut off.
              }
            </p>
            <p>
              If you have not run the command yet, someone else used its code:
              cancel it.
            </p>
          }
          @case ('joined') {
            @if (addedMachine.machine.replacesNode) {
              <p>
                {{ addedMachine.machine.name }} joined in place of the old
                machine, with its zone, devices and settings. It holds no relay
                lines: send its configuration from its page.
              </p>
            } @else {
              <p>
                {{ addedMachine.machine.name }} joined. It is admitted, with no
                zone and no relay lines: choose those on its page.
              </p>
            }
          }
          @case ('name-taken') {
            <p>
              A machine already said hello as {{ addedMachine.machine.name }},
              so this code no longer works. That machine is not admitted: check
              its card.
            </p>
          }
          @case ('ended') {
            <p>
              This code no longer works: it expired, was cancelled, or was used
              by a machine that never connected. Add it again for a new one.
            </p>
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        @if (canCancel()) {
          <button
            mat-button
            [disabled]="isBusy()"
            (click)="cancel(addedMachine)"
          >
            Cancel this machine
          </button>
        }
        <button mat-flat-button mat-dialog-close>Done</button>
      </mat-dialog-actions>
    } @else if (chosenHardware(); as hardware) {
      <h2 mat-dialog-title>{{ hardware.title }}</h2>
      <form [formGroup]="form" (ngSubmit)="add()">
        <mat-dialog-content>
          <mat-form-field>
            <mat-label>Name</mat-label>
            <input
              #nameField
              matInput
              formControlName="name"
              autocomplete="off"
            />
            <mat-hint
              >Lower-case letters, digits and -, such as bench-pi.</mat-hint
            >
          </mat-form-field>
          @if (replacedNode(); as node) {
            <section class="temp-replace" aria-live="polite">
              <temp-replace-node-notice [node]="node" />
              <mat-checkbox
                [checked]="isReplacementConfirmed()"
                (change)="confirmReplacing($event.checked ? node.slug : null)"
                >Replace {{ node.slug }} with this machine</mat-checkbox
              >
            </section>
          }
          <mat-radio-group
            formControlName="kind"
            [attr.aria-label]="'Kind of ' + hardware.type"
          >
            @for (offer of offers(); track offer.kind) {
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
          <button mat-button type="button" (click)="goBack()">Back</button>
          <button mat-flat-button type="submit" [disabled]="!canAdd()">
            Make its command
          </button>
        </mat-dialog-actions>
      </form>
    } @else {
      <h2 mat-dialog-title>Add hardware</h2>
      <mat-dialog-content>
        <p #firstQuestion class="temp-first-question" tabindex="-1">
          What are you adding?
        </p>
        <div class="temp-choices">
          @for (choice of hardwareChoices; track choice.type) {
            <button
              type="button"
              class="temp-choice"
              (click)="chooseHardware(choice)"
            >
              <strong>{{ choice.label }}</strong>
              <span class="temp-muted">{{ choice.description }}</span>
            </button>
          }
        </div>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Close</button>
      </mat-dialog-actions>
    }
  `,
  styles: `
    .temp-first-question:focus {
      outline: none;
    }
    .temp-choices {
      display: grid;
      gap: 0.75rem;
    }
    .temp-choice {
      display: grid;
      gap: 0.25rem;
      padding: 1rem;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 8px;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .temp-choice:hover {
      background: var(--mat-sys-surface-container-high);
    }
    .temp-choice:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: 2px;
    }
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
export class AddHardwareDialog {
  private readonly api = inject(ApiService);
  private readonly clipboard = inject(Clipboard);
  private readonly injector = inject(Injector);
  private readonly dialogRef = inject(MatDialogRef<AddHardwareDialog>);
  protected readonly data = inject<AddHardwareDialogData>(MAT_DIALOG_DATA);

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    kind: new FormControl<MachineKind | null>(null),
  });
  protected readonly hardwareChoices = HARDWARE_CHOICES;
  protected readonly chosenHardware = signal<HardwareChoice | null>(null);
  protected readonly offers = computed(() => {
    const hardware = this.chosenHardware();
    return hardware ? listOffersOfType(this.data.offers(), hardware.type) : [];
  });
  private readonly kind = toSignal(this.form.controls.kind.valueChanges, {
    initialValue: null,
  });
  private readonly nameField =
    viewChild<ElementRef<HTMLInputElement>>('nameField');
  private readonly firstQuestion =
    viewChild<ElementRef<HTMLElement>>('firstQuestion');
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
      this.kind() !== null &&
      this.name() !== '' &&
      (this.replacedNode() === undefined || this.isReplacementConfirmed()),
  );
  protected readonly isBusy = signal(false);
  protected readonly isCopied = signal(false);
  protected readonly added = signal<AddedMachine | null>(null);
  protected readonly readCommandBeforeCode = readCommandBeforeCode;
  private readonly lastListed = signal<WaitingMachine | null>(null);

  protected readonly progress = computed<JoinProgress | null>(() => {
    const added = this.added();
    return (
      added &&
      findJoinProgress({
        added,
        waitingMachines: this.data.waitingMachines(),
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
    effect(() => this.nameField()?.nativeElement.focus());
    effect(() => {
      const addedId = this.added()?.machine.id;
      const listed = this.data
        .waitingMachines()
        .find(({ id }) => id === addedId);
      if (listed !== undefined) this.lastListed.set(listed);
    });
  }

  protected readExpiry({ machine }: AddedMachine): string {
    return formatClockTime(machine.expiresAt);
  }

  protected copy(command: string): void {
    this.isCopied.set(this.clipboard.copy(command));
  }

  protected confirmReplacing(nodeName: string | null): void {
    this.nameConfirmedToReplace.set(nodeName);
  }

  protected chooseHardware(choice: HardwareChoice): void {
    this.chosenHardware.set(choice);
    this.form.controls.kind.setValue(findFirstAvailableKind(this.offers()));
  }

  protected goBack(): void {
    this.chosenHardware.set(null);
    afterNextRender(() => this.firstQuestion()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  protected add(): void {
    const kind = this.kind();
    if (!this.canAdd() || kind === null) return;
    this.isBusy.set(true);
    const replacesNode = this.replacedNode() !== undefined;
    this.api.addHardware({ name: this.name(), kind, replacesNode }).subscribe({
      next: (added) => this.showCommand(added),
      error: () => this.isBusy.set(false),
    });
  }

  protected cancel({ machine }: AddedMachine): void {
    this.isBusy.set(true);
    this.api.cancelMachine(machine.id).subscribe({
      next: () => this.dialogRef.close(),
      error: () => this.isBusy.set(false),
    });
  }

  // A stray click outside must not lose a code that is shown once.
  private showCommand(added: AddedMachine): void {
    this.dialogRef.disableClose = true;
    this.isBusy.set(false);
    this.added.set(added);
  }
}
