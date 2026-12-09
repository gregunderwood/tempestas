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
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import type { Observable } from 'rxjs';
import type { Device, Node, Zone } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import {
  chooseStartingZoneId,
  describeZoneMove,
  labelZoneChoice,
  type NodeZonePurpose,
} from './node-zone-choice';
import {
  describeRelaysStaying,
  describeRolesLeftWithNoSensor,
  findRolesLeftWithNoSensor,
  labelSensorLossAcceptance,
} from './zone-departure';

export interface NodeZoneDialogData {
  node: Node;
  zones: readonly Zone[];
  nodes: readonly Node[];
  devices: readonly Device[];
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
    MatCheckboxModule,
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
            @if (isNoZoneOffered) {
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
          <p class="temp-note move-note">{{ note }}</p>
        }
        @if (sensorWarning(); as warning) {
          <p class="temp-note temp-warn sensor-warning">{{ warning }}</p>
          <mat-checkbox formControlName="isSensorLossAccepted">{{
            sensorLossAcceptanceLabel()
          }}</mat-checkbox>
        }
        @if (relaysNote(); as note) {
          <p class="temp-note relays-note">{{ note }}</p>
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
      margin: 0 0 0.75rem;
    }
    .temp-warn {
      color: var(--mat-sys-error);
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
  // The server cannot take a node out of a zone, so "no zone" is offered only to a node in none.
  protected readonly isNoZoneOffered =
    this.isAdmitting && this.node.zoneId === null;
  protected readonly labelZoneChoice = labelZoneChoice;
  protected readonly isSaving = signal(false);

  protected readonly zoneChoice = new FormControl<string | null>(
    chooseStartingZoneId(this.node, this.zones, this.dialogInput.purpose),
  );

  private readonly sensorLossAcceptance = new FormControl(false, {
    nonNullable: true,
  });

  protected readonly form = new FormGroup({
    zoneId: this.zoneChoice,
    isSensorLossAccepted: this.sensorLossAcceptance,
  });

  private readonly chosenZoneId = toSignal(this.zoneChoice.valueChanges, {
    initialValue: this.zoneChoice.value,
  });

  private readonly isSensorLossAccepted = toSignal(
    this.sensorLossAcceptance.valueChanges,
    { initialValue: this.sensorLossAcceptance.value },
  );

  private readonly zoneLeft =
    this.zones.find((zone) => zone.id === this.node.zoneId) ?? null;

  private readonly isLeavingZone = computed(() => {
    const chosenZoneId = this.chosenZoneId();
    return chosenZoneId !== null && chosenZoneId !== this.node.zoneId;
  });

  private readonly rolesLeftWithNoSensor = computed(() => {
    if (!this.isLeavingZone() || this.zoneLeft === null) return [];
    return findRolesLeftWithNoSensor(this.node, this.zoneLeft, {
      nodes: this.dialogInput.nodes,
      devices: this.dialogInput.devices,
    });
  });

  protected readonly moveNote = computed(() =>
    describeZoneMove(this.node, this.zones, this.chosenZoneId()),
  );

  protected readonly sensorWarning = computed(() => {
    const roles = this.rolesLeftWithNoSensor();
    if (roles.length === 0 || this.zoneLeft === null) return null;
    return describeRolesLeftWithNoSensor(this.zoneLeft.displayName, roles);
  });

  protected readonly sensorLossAcceptanceLabel = computed(() =>
    labelSensorLossAcceptance(this.rolesLeftWithNoSensor()),
  );

  protected readonly relaysNote = computed(() =>
    this.isLeavingZone() ? describeRelaysStaying(this.node) : null,
  );

  private readonly isAwaitingSensorLossAcceptance = computed(
    () =>
      this.rolesLeftWithNoSensor().length > 0 && !this.isSensorLossAccepted(),
  );

  // Moving to the zone it is already in would save nothing.
  protected readonly canSave = computed(() => {
    if (this.isSaving()) return false;
    if (this.isAwaitingSensorLossAcceptance()) return false;
    if (this.isAdmitting) return true;
    return this.isLeavingZone();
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
