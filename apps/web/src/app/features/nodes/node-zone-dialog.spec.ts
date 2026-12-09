import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import type { Node, Zone } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import type { NodeZonePurpose } from './node-zone-choice';
import { NodeZoneDialog } from './node-zone-dialog';

const GREENHOUSE = {
  id: 'z1',
  slug: 'greenhouse',
  displayName: 'Greenhouse',
} as Zone;
const SEED_ROOM = {
  id: 'z2',
  slug: 'seed-room',
  displayName: 'Seed room',
} as Zone;

function renderDialog(
  purpose: NodeZonePurpose,
  zones: Zone[],
  zoneId: string | null = 'z1',
) {
  const node = {
    id: 'n1',
    slug: 'sim-pi',
    displayName: 'sim-pi',
    zoneId,
  } as Node;
  const close = vi.fn();
  const editNode = vi.fn().mockReturnValue(of(node));
  const admitNode = vi.fn().mockReturnValue(of(node));
  TestBed.configureTestingModule({
    imports: [NodeZoneDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode, admitNode } },
      { provide: MatDialogRef, useValue: { close } },
      { provide: MAT_DIALOG_DATA, useValue: { node, zones, purpose } },
    ],
  });
  const fixture = TestBed.createComponent(NodeZoneDialog);
  fixture.detectChanges();
  const component = fixture.componentInstance as unknown as {
    zoneChoice: { setValue(zoneId: string | null): void };
  };
  const dialog = fixture.nativeElement as HTMLElement;
  return {
    dialog,
    close,
    editNode,
    admitNode,
    choose(zoneId: string | null) {
      component.zoneChoice.setValue(zoneId);
      fixture.detectChanges();
    },
    findSubmit: () =>
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]'),
  };
}

describe('NodeZoneDialog', () => {
  it('moves the node to the chosen zone, saying whose rules it now feeds', () => {
    const { dialog, editNode, close, choose, findSubmit } = renderDialog(
      'move',
      [GREENHOUSE, SEED_ROOM],
    );

    choose('z2');
    expect(dialog.textContent).toContain(
      "stop counting for Greenhouse's rules",
    );
    findSubmit()?.click();

    expect(editNode).toHaveBeenCalledWith('n1', { zoneId: 'z2' });
    expect(close).toHaveBeenCalled();
  });

  it('will not save a move to the zone the node is already in', () => {
    const { findSubmit } = renderDialog('move', [GREENHOUSE, SEED_ROOM]);

    expect(findSubmit()?.disabled).toBe(true);
  });

  it('admits the node into the chosen zone', () => {
    const { admitNode, choose, findSubmit } = renderDialog(
      'admit',
      [GREENHOUSE, SEED_ROOM],
      null,
    );

    choose('z2');
    findSubmit()?.click();

    expect(admitNode).toHaveBeenCalledWith('n1', { zoneId: 'z2' });
  });

  it('admits the node into no zone when that is the choice', () => {
    const { admitNode, findSubmit } = renderDialog(
      'admit',
      [GREENHOUSE, SEED_ROOM],
      null,
    );

    findSubmit()?.click();

    expect(admitNode).toHaveBeenCalledWith('n1', {});
  });
});
