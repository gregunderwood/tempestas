import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { HoldTimeDialog } from './hold-time-dialog';
import { configurableNode } from './node-configuration-fixtures';

function renderDialog(chosenS: number | null) {
  const shown = configurableNode({
    deadMan: { chosenS, runningS: 30, isSettable: true },
  });
  const close = vi.fn();
  const editNode = vi.fn().mockReturnValue(of(shown));
  TestBed.configureTestingModule({
    imports: [HoldTimeDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode } },
      { provide: MatDialogRef, useValue: { close } },
      { provide: MAT_DIALOG_DATA, useValue: { node: shown } },
    ],
  });
  const fixture = TestBed.createComponent(HoldTimeDialog);
  fixture.detectChanges();
  const dialog = fixture.nativeElement as HTMLElement;
  const [minutes, seconds] = dialog.querySelectorAll('input');
  return {
    dialog,
    close,
    editNode,
    minutes,
    seconds,
    typeInto(input: HTMLInputElement, text: string) {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    },
    findSave: () =>
      [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Save',
      ),
  };
}

// jsdom never reports the text a real browser cannot read as a number.
function markUnreadable(input: HTMLInputElement): void {
  Object.defineProperty(input, 'validity', { value: { badInput: true } });
}

describe('HoldTimeDialog', () => {
  it('saves the time in seconds, and says saving sends nothing', () => {
    const { dialog, close, editNode, minutes, typeInto, findSave } =
      renderDialog(null);
    expect(dialog.textContent).toContain('Saving sends nothing');

    typeInto(minutes, '10');
    expect(dialog.textContent).toContain('Holds for 10 min.');
    findSave()?.click();

    expect(editNode).toHaveBeenCalledWith('taldain-id', { deadManS: 600 });
    expect(close).toHaveBeenCalled();
  });

  it('goes back to the default when both are cleared', () => {
    const { dialog, editNode, minutes, seconds, typeInto, findSave } =
      renderDialog(600);
    expect(minutes.value).toBe('10');

    typeInto(minutes, '');
    typeInto(seconds, '');
    expect(dialog.textContent).toContain('default of 30 s');
    findSave()?.click();

    expect(editNode).toHaveBeenCalledWith('taldain-id', { deadManS: null });
  });

  it('refuses text that is not a number instead of taking it as blank', () => {
    const { dialog, minutes, typeInto, findSave } = renderDialog(null);

    markUnreadable(minutes);
    typeInto(minutes, '');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'Choose from 30 s to 15 min',
    );
    expect(findSave()?.disabled).toBe(true);
  });

  it('names the bounds, and will not save a time outside them', () => {
    const { dialog, editNode, minutes, typeInto, findSave } =
      renderDialog(null);

    typeInto(minutes, '60');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'Choose from 30 s to 15 min',
    );
    expect(findSave()?.disabled).toBe(true);
    findSave()?.click();
    expect(editNode).not.toHaveBeenCalled();
  });
});
