import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import {
  NO_BOARD_SETTINGS,
  describeBoardSettingsProblem,
  type BoardReport,
  type BoardSettings,
  type Device,
  type Node,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { listOneWirePinChoices } from './board-settings-pins';

export interface BoardSettingsDialogData {
  node: Node;
  board: BoardReport;
  devices: readonly Device[];
}

export const BOARD_SETTINGS_DIALOG_SIZE = {
  width: '30rem',
  maxWidth: 'calc(100vw - 32px)',
};

@Component({
  selector: 'temp-board-settings-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Board of {{ node.displayName }}</h2>
    <mat-dialog-content>
      <p class="temp-muted">
        Saving sends nothing. These go to the agent with its sensor and relay
        lines when its configuration is next sent, and come into force when it
        reboots.
      </p>

      <mat-checkbox
        [checked]="settings().isI2cOn || board.isI2cSetByHand"
        [disabled]="board.isI2cSetByHand"
        (change)="chooseI2c($event.checked)"
      >
        I2C, for an SCD4x on BCM 2 and 3
      </mat-checkbox>
      @if (board.isI2cSetByHand) {
        <p class="temp-muted note">
          Turned on by hand in config.txt, which tempestas leaves alone.
        </p>
      }

      @if (board.oneWirePinSetByHand; as pin) {
        <p class="temp-muted note">
          1-wire is turned on by hand in config.txt, on BCM {{ pin }}, which
          tempestas leaves alone.
        </p>
      } @else {
        <mat-form-field>
          <mat-label>1-wire, for DS18B20 probes</mat-label>
          <mat-select
            [value]="settings().oneWirePin"
            (valueChange)="chooseOneWirePin($event)"
          >
            <mat-option [value]="null">Off</mat-option>
            @for (choice of pinChoices(); track choice.pin) {
              <mat-option
                [value]="choice.pin"
                [disabled]="choice.usedBy !== null"
              >
                On BCM {{ choice.pin }}
                @if (choice.usedBy) {
                  (used by {{ choice.usedBy }})
                }
              </mat-option>
            }
          </mat-select>
          <mat-hint
            >The pin the probes’ data wire is on; BCM 4 is usual.</mat-hint
          >
        </mat-form-field>
      }

      @if (problem(); as shownProblem) {
        <p class="temp-problem" role="alert">{{ shownProblem }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button
        mat-flat-button
        type="button"
        [disabled]="isSaving() || problem() !== null"
        (click)="save()"
      >
        Save
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    mat-dialog-content {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    mat-form-field {
      width: 100%;
    }
    .temp-muted {
      opacity: 0.7;
    }
    .note {
      margin: 0;
    }
    .temp-problem {
      margin: 0 0 1rem;
      padding: 0.5rem 0.75rem;
      border-left: 4px solid var(--mat-sys-error);
    }
  `,
})
export class BoardSettingsDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<BoardSettingsDialog, Node>);
  private readonly dialogInput =
    inject<BoardSettingsDialogData>(MAT_DIALOG_DATA);

  protected readonly node = this.dialogInput.node;
  protected readonly board = this.dialogInput.board;
  protected readonly isSaving = signal(false);
  protected readonly settings = signal<BoardSettings>(
    this.node.configuration.boardSettings ?? NO_BOARD_SETTINGS,
  );

  protected readonly pinChoices = computed(() =>
    listOneWirePinChoices(
      this.board,
      this.settings(),
      this.dialogInput.devices,
    ),
  );
  protected readonly problem = computed(() =>
    describeBoardSettingsProblem(this.settings(), this.board.headerPins),
  );

  protected chooseI2c(isI2cOn: boolean): void {
    this.settings.update((settings) => ({ ...settings, isI2cOn }));
  }

  protected chooseOneWirePin(oneWirePin: number | null): void {
    this.settings.update((settings) => ({ ...settings, oneWirePin }));
  }

  protected save(): void {
    if (this.problem() !== null) return;
    this.isSaving.set(true);
    this.api
      .editNode(this.node.id, { boardSettings: this.settings() })
      .subscribe({
        next: (saved) => this.dialogRef.close(saved),
        error: () => this.isSaving.set(false),
      });
  }
}
