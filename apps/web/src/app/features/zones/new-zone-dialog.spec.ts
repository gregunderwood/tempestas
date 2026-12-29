import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MatDialogRef } from '@angular/material/dialog';
import { of, throwError, type Observable } from 'rxjs';
import type { NewZoneDefaults, Zone } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { NewZoneDialog } from './new-zone-dialog';

const CREATED = { id: 'z-seed', slug: 'seed-room' } as Zone;

function renderDialog(
  defaults: Observable<NewZoneDefaults> = of({ timezone: 'America/Edmonton' }),
) {
  const close = vi.fn();
  const createZone = vi.fn().mockReturnValue(of(CREATED));
  TestBed.configureTestingModule({
    imports: [NewZoneDialog],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: ApiService,
        useValue: { createZone, fetchNewZoneDefaults: () => defaults },
      },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  const fixture = TestBed.createComponent(NewZoneDialog);
  fixture.detectChanges();
  const dialog = fixture.nativeElement as HTMLElement;
  const findInput = (label: string): HTMLInputElement => {
    const input = [...dialog.querySelectorAll('mat-form-field')]
      .find((field) => field.querySelector('mat-label')?.textContent === label)
      ?.querySelector('input');
    if (!input) throw new Error(`No field labelled ${label}`);
    return input;
  };
  return {
    dialog,
    close,
    createZone,
    findInput,
    typeInto(label: string, text: string) {
      const input = findInput(label);
      input.value = text;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    },
    findCreate: () =>
      [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Create',
      ),
  };
}

describe('NewZoneDialog', () => {
  it("starts on the server's timezone and says every rule starts off", () => {
    const { dialog, findInput } = renderDialog();

    expect(findInput('Timezone').value).toBe('America/Edmonton');
    expect(dialog.textContent).toContain('Every rule starts off');
  });

  it('makes the slug from the name, then creates the zone', () => {
    const { close, createZone, findInput, typeInto, findCreate } =
      renderDialog();

    typeInto('Name', 'Seed Room 2');
    expect(findInput('Slug').value).toBe('seed-room-2');
    findCreate()?.click();

    expect(createZone).toHaveBeenCalledWith({
      displayName: 'Seed Room 2',
      slug: 'seed-room-2',
      timezone: 'America/Edmonton',
    });
    expect(close).toHaveBeenCalledWith(CREATED);
  });

  it('keeps a slug the person typed when the name changes', () => {
    const { findInput, typeInto } = renderDialog();

    typeInto('Name', 'Seed room');
    typeInto('Slug', 'nursery');
    typeInto('Name', 'Seed room east');

    expect(findInput('Slug').value).toBe('nursery');
  });

  it('will not create a zone with a slug the server would refuse', () => {
    const { dialog, createZone, typeInto, findCreate } = renderDialog();

    typeInto('Name', 'Seed room');
    typeInto('Slug', 'Seed Room');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'such as seed-room',
    );
    expect(findCreate()?.disabled).toBe(true);
    findCreate()?.click();
    expect(createZone).not.toHaveBeenCalled();
  });

  it('leaves the timezone for the person when the server cannot say', () => {
    const { findInput } = renderDialog(throwError(() => new Error('offline')));

    expect(findInput('Timezone').value).toBe('');
  });

  it('stays open to try again when the server refuses', () => {
    const { close, createZone, typeInto, findCreate } = renderDialog();
    createZone.mockReturnValue(throwError(() => new Error('taken')));

    typeInto('Name', 'Seed room');
    findCreate()?.click();

    expect(close).not.toHaveBeenCalled();
    expect(findCreate()?.disabled).toBe(false);
  });
});
