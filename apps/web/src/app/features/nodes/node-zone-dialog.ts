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
import { MatSelectModule } from '@angular/material/select';
import type { Observable } from 'rxjs';
import type { Node, Zone } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  chooseStartingZoneId,
  describeZoneMove,
  labelZoneChoice,
  type NodeZonePurpose,
} from './node-zone-choice';

export interface NodeZoneDialogData {
  node: Node;
  zones: readonly Zone[];
  purpose: NodeZonePurpose;
}

export const NODE_ZONE_DIALOG_SIZE = {
  width: '30rem',
  maxWidth: 'calc(100vw - 32px)',
};

@Component({
  selector: 'temp-node-zone-dialog',
  imports: [
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>
      {{ isAdmitting ? 'Admit' : 'Zone for' }} {{ node.displayName }}
    </h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        <mat-form-field>
          <mat-label>Zone</mat-label>
          <mat-select formControlName="zoneId">
            @if (isAdmitting) {
              <mat-option [value]="null">No zone yet</mat-option>
            }
            @for (zone of zones; track zone.id) {
              <mat-option [value]="zone.id">{{
                labelZoneChoice(zone)
              }}</mat-option>
            }
          </mat-select>
        </mat-form-field>
        @if (moveNote(); as note) {
          <p class="temp-note">{{ note }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="!canSave()">
          {{ isAdmitting ? 'Admit' : 'Save' }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styles: `
    mat-form-field {
      width: 100%;
    }
    .temp-note {
      margin: 0;
    }
  `,
})
export class NodeZoneDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<NodeZoneDialog, Node>);
  private readonly dialogInput = inject<NodeZoneDialogData>(MAT_DIALOG_DATA);

  protected readonly node = this.dialogInput.node;
  protected readonly zones = this.dialogInput.zones;
  protected readonly isAdmitting = this.dialogInput.purpose === 'admit';
  protected readonly labelZoneChoice = labelZoneChoice;
  protected readonly isSaving = signal(false);

  protected readonly zoneChoice = new FormControl<string | null>(
    chooseStartingZoneId(this.node, this.zones, this.dialogInput.purpose),
  );

  protected readonly form = new FormGroup({ zoneId: this.zoneChoice });

  private readonly chosenZoneId = toSignal(this.zoneChoice.valueChanges, {
    initialValue: this.zoneChoice.value,
  });

  protected readonly moveNote = computed(() =>
    describeZoneMove(this.node, this.zones, this.chosenZoneId()),
  );

  // Moving to the zone it is already in would save nothing.
  protected readonly canSave = computed(() => {
    if (this.isSaving()) return false;
    if (this.isAdmitting) return true;
    const chosenZoneId = this.chosenZoneId();
    return chosenZoneId !== null && chosenZoneId !== this.node.zoneId;
  });

  save(): void {
    if (!this.canSave()) return;
    this.isSaving.set(true);
    this.sendChoice(this.chosenZoneId() ?? null).subscribe({
      next: (saved) => this.dialogRef.close(saved),
      error: () => this.isSaving.set(false),
    });
  }

  private sendChoice(zoneId: string | null): Observable<Node> {
    const zoneFields = zoneId === null ? {} : { zoneId };
    return this.isAdmitting
      ? this.api.admitNode(this.node.id, zoneFields)
      : this.api.editNode(this.node.id, zoneFields);
  }
}
