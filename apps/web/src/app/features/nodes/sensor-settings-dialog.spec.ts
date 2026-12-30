import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { BoardReport, NodeConfigSensor } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { boardReport, configurableNode } from './node-configuration-fixtures';
import { SensorSettingsDialog } from './sensor-settings-dialog';

function renderDialog(
  sensor: NodeConfigSensor,
  board: BoardReport | null = null,
) {
  const shown = configurableNode({ sensor }, { board });
  const node = signal(shown);
  const close = vi.fn();
  const editNode = vi.fn().mockReturnValue(of(shown));
  TestBed.configureTestingModule({
    imports: [SensorSettingsDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode } },
      { provide: MatDialogRef, useValue: { close } },
      { provide: MAT_DIALOG_DATA, useValue: { node } },
    ],
  });
  const fixture = TestBed.createComponent(SensorSettingsDialog);
  fixture.detectChanges();
  const dialog = fixture.nativeElement as HTMLElement;
  return {
    dialog,
    close,
    editNode,
    reportBoard(changed: BoardReport) {
      node.set({ ...shown, board: changed });
      fixture.detectChanges();
    },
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
      'Sample every must be from 5 to 15 s',
    );
    expect(findSave()?.disabled).toBe(true);
    findSave()?.click();
    expect(editNode).not.toHaveBeenCalled();
  });

  it('asks for probes one a line on a node that reports none it found', () => {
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

  describe('on a node that reports the probes it found', () => {
    const PIPE = { rom: '28-0316a279d1ff', temperatureC: 4.31 };
    const TANK = { rom: '28-0316a279e0a4', temperatureC: 11.62 };

    it('lists them to be named, and saves only the named ones', () => {
      const { dialog, editNode, typeInto, findSave } = renderDialog(
        { kind: 'ds18b20' },
        boardReport({ probes: [PIPE, TANK] }),
      );
      expect(dialog.querySelector('textarea')).toBeNull();
      expect(dialog.textContent).toContain('4.3 °C');

      typeInto(PIPE.rom, 'pipe');
      findSave()?.click();

      expect(editNode).toHaveBeenCalledWith('taldain-id', {
        sensorSettings: {
          kind: 'ds18b20',
          probes: [{ rom: PIPE.rom, sensorId: 'pipe' }],
        },
      });
    });

    it('shows a probe warming, or plugged in, while the dialog is open', () => {
      const { dialog, typeInto, reportBoard, findSave, editNode } =
        renderDialog({ kind: 'ds18b20' }, boardReport({ probes: [PIPE] }));
      typeInto(PIPE.rom, 'pipe');

      reportBoard(
        boardReport({ probes: [{ ...PIPE, temperatureC: 24.06 }, TANK] }),
      );

      expect(dialog.textContent).toContain('24.1 °C');
      expect(dialog.textContent).toContain(TANK.rom);
      findSave()?.click();
      expect(editNode.mock.calls[0][1].sensorSettings.probes).toEqual([
        { rom: PIPE.rom, sensorId: 'pipe' },
      ]);
    });

    it('keeps a named probe that is not on the bus, and says so', () => {
      const { dialog, editNode, findSave } = renderDialog(
        {
          kind: 'ds18b20',
          probes: [{ rom: TANK.rom, sensorId: 'tank' }],
        },
        boardReport({ probes: [PIPE] }),
      );

      expect(dialog.textContent).toMatch(
        new RegExp(`${TANK.rom}:\\s+not found on the bus`),
      );
      findSave()?.click();

      expect(editNode.mock.calls[0][1].sensorSettings.probes).toEqual([
        { rom: TANK.rom, sensorId: 'tank' },
      ]);
    });

    it('says what to check when it found none', () => {
      const { dialog, findSave } = renderDialog(
        { kind: 'ds18b20' },
        boardReport(),
      );

      expect(dialog.textContent).toContain('No probes found');
      expect(findSave()?.disabled).toBe(true);
    });
  });
});
