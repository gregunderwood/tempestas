import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MatCheckboxHarness } from '@angular/material/checkbox/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { BoardReport, BoardSettings, Device } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { boardReport, configurableNode } from './node-configuration-fixtures';
import { BoardSettingsDialog } from './board-settings-dialog';

const HEATER = { id: 'heater-id', name: 'Heater', gpio: 5 } as Device;

async function renderDialog(
  options: { board?: BoardReport; boardSettings?: BoardSettings } = {},
) {
  const board = options.board ?? boardReport();
  const shown = configurableNode(
    { boardSettings: options.boardSettings ?? null },
    { board },
  );
  const editNode = vi.fn().mockReturnValue(of(shown));
  const close = vi.fn();
  TestBed.configureTestingModule({
    imports: [BoardSettingsDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode } },
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: MAT_DIALOG_DATA,
        useValue: { node: shown, board, devices: [HEATER] },
      },
    ],
  });
  const fixture = TestBed.createComponent(BoardSettingsDialog);
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  const dialog = fixture.nativeElement as HTMLElement;
  const findOneWire = () => dialog.querySelector('mat-select');
  return {
    dialog,
    editNode,
    close,
    findI2c: () => loader.getHarness(MatCheckboxHarness),
    findOneWire,
    async openPins(): Promise<HTMLElement[]> {
      findOneWire()
        ?.querySelector<HTMLElement>('.mat-mdc-select-trigger')
        ?.click();
      await fixture.whenStable();
      return [...document.querySelectorAll<HTMLElement>('mat-option')];
    },
    findSave: () =>
      [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Save',
      ),
  };
}

describe('BoardSettingsDialog', () => {
  it('saves the chosen buses, and says saving sends nothing', async () => {
    const { dialog, editNode, close, findI2c, openPins, findSave } =
      await renderDialog();
    expect(dialog.textContent).toContain('Saving sends nothing');

    await (await findI2c()).check();
    const pins = await openPins();
    pins.find((pin) => pin.textContent?.includes('On BCM 17'))?.click();
    findSave()?.click();

    expect(editNode).toHaveBeenCalledWith('taldain-id', {
      boardSettings: { isI2cOn: true, oneWirePin: 17 },
    });
    expect(close).toHaveBeenCalled();
  });

  it('offers only the pins this board has, with a relay’s and I2C’s named', async () => {
    const { openPins } = await renderDialog({
      board: boardReport({ headerPins: [2, 4, 5], isI2cSetByHand: true }),
    });

    const shown = (await openPins()).map((pin) => ({
      text: pin.textContent?.replace(/\s+/g, ' ').trim(),
      isDisabled: pin.classList.contains('mdc-list-item--disabled'),
    }));
    expect(shown).toEqual([
      { text: 'Off', isDisabled: false },
      { text: 'On BCM 2 (used by I2C)', isDisabled: true },
      { text: 'On BCM 4', isDisabled: false },
      { text: 'On BCM 5 (used by Heater)', isDisabled: true },
    ]);
  });

  it('will not save I2C on over a 1-wire bus on its pins', async () => {
    const { dialog, editNode, findI2c, findSave } = await renderDialog({
      boardSettings: { isI2cOn: false, oneWirePin: 3 },
    });

    await (await findI2c()).check();

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'BCM 3 carries I2C',
    );
    findSave()?.click();
    expect(editNode).not.toHaveBeenCalled();
  });

  it('offers no change to a bus set by hand', async () => {
    const { dialog, findI2c, findOneWire } = await renderDialog({
      board: boardReport({
        isI2cOn: true,
        isI2cSetByHand: true,
        oneWirePin: 4,
        oneWirePinSetByHand: 4,
      }),
    });

    const i2c = await findI2c();
    expect(await i2c.isChecked()).toBe(true);
    expect(await i2c.isDisabled()).toBe(true);
    expect(findOneWire()).toBeNull();
    expect(dialog.textContent).toContain('by hand in config.txt, on BCM 4');
  });
});
