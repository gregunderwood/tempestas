import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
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
import { MatSelectModule } from '@angular/material/select';
import { map } from 'rxjs';
import {
  MAX_SAMPLE_INTERVAL_S,
  MIN_SAMPLE_INTERVAL_S,
  SETTABLE_SENSOR_KINDS,
  describeSensorSettingsProblem,
  type Node,
  type NodeConfigSensor,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { listProbes } from './node-board-view';
import {
  buildSensorSettings,
  nameFieldsByLabel,
  readProbeNames,
  readSensorSettingsForm,
  readsSetting,
  writeProbeLines,
  type SensorSetting,
  type SensorSettingsFormValue,
} from './sensor-settings-form';

// Live, so a probe warmed in the hand while the dialog is open shows which one it is.
export interface SensorSettingsDialogData {
  node: Signal<Node>;
}

const SENSOR_KIND_CHOICES: Record<NodeConfigSensor['kind'], string> = {
  none: 'None',
  scd4x: 'SCD4x (CO₂, temperature, humidity)',
  ds18b20: 'DS18B20 temperature probes',
  simulated: 'Simulated, for a virtual environment',
};

export const SENSOR_SETTINGS_DIALOG_SIZE = {
  width: '34rem',
  maxWidth: 'calc(100vw - 32px)',
};

@Component({
  selector: 'temp-sensor-settings-dialog',
  imports: [
    DecimalPipe,
    ReactiveFormsModule,
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Sensor on {{ node.displayName }}</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content>
        <p class="temp-muted">
          Saving sends nothing. The sensor goes to the agent with its relay
          lines when its configuration is next sent.
        </p>

        <mat-form-field>
          <mat-label>Sensor</mat-label>
          <mat-select formControlName="kind">
            @for (kind of kinds; track kind) {
              <mat-option [value]="kind">{{ kindChoices[kind] }}</mat-option>
            }
          </mat-select>
        </mat-form-field>

        @if (isShown('sensorId')) {
          <mat-form-field>
            <mat-label>Sensor id</mat-label>
            <input matInput formControlName="sensorId" />
            <mat-hint>Left blank, the agent names it.</mat-hint>
          </mat-form-field>
        }

        @if (isShown('sampleIntervalS')) {
          <mat-form-field>
            <mat-label>Sample every (seconds)</mat-label>
            <input
              matInput
              type="number"
              inputmode="numeric"
              formControlName="sampleIntervalS"
              [min]="minSampleInterval"
              [max]="maxSampleInterval"
            />
            <mat-hint
              >{{ minSampleInterval }} to {{ maxSampleInterval }}; left blank,
              the agent's default.</mat-hint
            >
          </mat-form-field>
        }

        @if (isShown('temperatureOffsetC')) {
          <mat-form-field>
            <mat-label>Temperature offset (°C)</mat-label>
            <input
              matInput
              type="number"
              inputmode="decimal"
              formControlName="temperatureOffsetC"
            />
          </mat-form-field>
        }

        @if (isShown('altitudeM')) {
          <mat-form-field>
            <mat-label>Altitude (m)</mat-label>
            <input
              matInput
              type="number"
              inputmode="numeric"
              formControlName="altitudeM"
            />
            <mat-hint>Corrects the CO₂ reading for air pressure.</mat-hint>
          </mat-form-field>
        }

        @if (isShown('probes') && board()) {
          <h3>Probes found on the 1-wire bus</h3>
          <p class="temp-muted">
            Name each one to read it. Warm one in your hand to see which it is.
          </p>
          @for (probe of probes(); track probe.rom) {
            <mat-form-field>
              <mat-label
                >{{ probe.rom }}:
                @if (probe.isMissing) {
                  not found on the bus
                } @else if (probe.temperatureC !== null) {
                  {{ probe.temperatureC | number: '1.1-1' }} °C
                } @else {
                  no temperature
                }
              </mat-label>
              <input
                matInput
                class="probe-name"
                [value]="findProbeName(probe.rom)"
                (input)="nameProbe(probe.rom, probeNameInput.value)"
                #probeNameInput
              />
              @if (probe.isMissing) {
                <mat-hint
                  >Kept until its name is cleared. Check its wiring.</mat-hint
                >
              }
            </mat-form-field>
          } @empty {
            <p class="temp-problem">
              No probes found. Turn 1-wire on for this agent’s board, reboot it,
              and check the probes’ wiring and their 4.7 kΩ pull-up.
            </p>
          }
        } @else if (isShown('probes')) {
          <mat-form-field>
            <mat-label>Probes</mat-label>
            <textarea
              matInput
              rows="3"
              formControlName="probes"
              placeholder="28-0123456789ab floor"
            ></textarea>
            <mat-hint>One a line: its ROM, then its sensor id.</mat-hint>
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
          type="submit"
          [disabled]="isSaving() || problem() !== null"
        >
          Save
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
    h3 {
      margin: 0.5rem 0 0;
      font-size: 0.95rem;
      font-weight: 500;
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
export class SensorSettingsDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(MatDialogRef<SensorSettingsDialog, Node>);
  private readonly dialogInput =
    inject<SensorSettingsDialogData>(MAT_DIALOG_DATA);

  protected readonly node = this.dialogInput.node();
  protected readonly board = computed(() => this.dialogInput.node().board);
  protected readonly kinds = SETTABLE_SENSOR_KINDS;
  protected readonly kindChoices = SENSOR_KIND_CHOICES;
  protected readonly minSampleInterval = MIN_SAMPLE_INTERVAL_S;
  protected readonly maxSampleInterval = MAX_SAMPLE_INTERVAL_S;
  protected readonly isSaving = signal(false);

  protected readonly form = buildForm(
    readSensorSettingsForm(this.node.configuration.sensor),
  );

  protected readonly formValue = toSignal(
    this.form.valueChanges.pipe(map(() => this.form.getRawValue())),
    { initialValue: this.form.getRawValue() },
  );

  private readonly probeNames = signal(
    readProbeNames(this.node.configuration.sensor),
  );

  protected readonly probes = computed(() => {
    const board = this.board();
    return board ? listProbes(board, this.node.configuration.sensor) : [];
  });

  private readonly settings = computed(() =>
    buildSensorSettings(
      this.board()
        ? { ...this.formValue(), probes: writeProbeLines(this.probeNames()) }
        : this.formValue(),
    ),
  );

  private readonly settingsProblem = computed(() =>
    describeSensorSettingsProblem(this.settings()),
  );

  protected readonly problem = computed(() => {
    const problem = this.settingsProblem();
    return problem === null ? null : nameFieldsByLabel(problem);
  });

  protected findProbeName(rom: string): string {
    return this.probeNames().get(rom) ?? '';
  }

  protected nameProbe(rom: string, name: string): void {
    this.probeNames.update((names) => new Map(names).set(rom, name));
  }

  protected isShown(setting: SensorSetting): boolean {
    return readsSetting(this.formValue().kind, setting);
  }

  save(): void {
    if (this.problem() !== null) return;
    this.isSaving.set(true);
    this.api
      .editNode(this.node.id, { sensorSettings: this.settings() })
      .subscribe({
        next: (saved) => this.dialogRef.close(saved),
        error: () => this.isSaving.set(false),
      });
  }
}

function buildForm(initial: SensorSettingsFormValue) {
  return new FormGroup({
    kind: new FormControl(initial.kind, { nonNullable: true }),
    sensorId: new FormControl(initial.sensorId, { nonNullable: true }),
    sampleIntervalS: new FormControl<number | null>(initial.sampleIntervalS),
    temperatureOffsetC: new FormControl<number | null>(
      initial.temperatureOffsetC,
    ),
    altitudeM: new FormControl<number | null>(initial.altitudeM),
    probes: new FormControl(initial.probes, { nonNullable: true }),
  });
}
