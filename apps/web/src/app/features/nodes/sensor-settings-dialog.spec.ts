import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { NodeConfigSensor } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { configurableNode } from './node-configuration-fixtures';
import { SensorSettingsDialog } from './sensor-settings-dialog';

function renderDialog(sensor: NodeConfigSensor) {
  const shown = configurableNode({ sensor });
  const close = vi.fn();
  const editNode = vi.fn().mockReturnValue(of(shown));
  TestBed.configureTestingModule({
    imports: [SensorSettingsDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode } },
      { provide: MatDialogRef, useValue: { close } },
      { provide: MAT_DIALOG_DATA, useValue: { node: shown } },
    ],
  });
  const fixture = TestBed.createComponent(SensorSettingsDialog);
  fixture.detectChanges();
  const dialog = fixture.nativeElement as HTMLElement;
  return {
    dialog,
    close,
    editNode,
    typeInto(label: string, text: string) {
      const field = [...dialog.querySelectorAll('mat-form-field')]
        .find((candidate) => candidate.textContent?.includes(label))
        ?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          'input, textarea',
        );
      if (!field) throw new Error(`No field labelled ${label}`);
      field.value = text;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    },
    findSave: () =>
      [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Save',
      ),
  };
}

describe('SensorSettingsDialog', () => {
  it('saves the settings onto the node, and says saving sends nothing', () => {
    const { dialog, editNode, close, typeInto, findSave } = renderDialog({
      kind: 'scd4x',
    });
    expect(dialog.textContent).toContain('Saving sends nothing');

    typeInto('Altitude', '640');
    findSave()?.click();

    expect(editNode).toHaveBeenCalledWith('taldain-id', {
      sensorSettings: { kind: 'scd4x', altitudeM: 640 },
    });
    expect(close).toHaveBeenCalled();
  });

  it('names what the agent would refuse, and will not save it', () => {
    const { dialog, editNode, typeInto, findSave } = renderDialog({
      kind: 'scd4x',
    });

    typeInto('Sample every', '2');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'sampleIntervalS must be from 5 to 15 s',
    );
    expect(findSave()?.disabled).toBe(true);
    findSave()?.click();
    expect(editNode).not.toHaveBeenCalled();
  });

  it('asks for probes on a DS18B20, one a line', () => {
    const { editNode, typeInto, findSave } = renderDialog({
      kind: 'ds18b20',
      probes: [{ rom: '28-0123456789ab', sensorId: 'floor' }],
    });

    typeInto('Probes', '28-0123456789ab floor\n28-0123456789ac bench');
    findSave()?.click();

    expect(editNode).toHaveBeenCalledWith('taldain-id', {
      sensorSettings: {
        kind: 'ds18b20',
        probes: [
          { rom: '28-0123456789ab', sensorId: 'floor' },
          { rom: '28-0123456789ac', sensorId: 'bench' },
        ],
      },
    });
  });
});
