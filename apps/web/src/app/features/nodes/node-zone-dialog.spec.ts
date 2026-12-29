import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError, type Observable } from 'rxjs';
import {
  ApiErrorCode,
  DeviceRole,
  NodeStatus,
  type Device,
  type Node,
  type Zone,
} from '@tempestas/domain';
import { PUMPHOUSE } from '../zones/zone-fixtures';
import { ApiService } from '../../core/api.service';
import type { NodeZonePurpose } from './node-zone-choice';
import { NodeZoneDialog, STALE_SOURCES_NOTE } from './node-zone-dialog';

const RULES_OFF = { ...PUMPHOUSE.rulesConfig, enabledRoles: [], rules: {} };
const GREENHOUSE = {
  id: 'z1',
  slug: 'greenhouse',
  displayName: 'Greenhouse',
  rulesConfig: RULES_OFF,
  updatedAt: PUMPHOUSE.updatedAt,
} as Zone;
const SEED_ROOM = {
  id: 'z2',
  slug: 'seed-room',
  displayName: 'Seed room',
  rulesConfig: RULES_OFF,
  updatedAt: PUMPHOUSE.updatedAt,
} as Zone;

interface DialogSetting {
  zoneId?: string | null;
  nodeFields?: Partial<Node>;
  otherNodes?: Node[];
  devices?: Device[];
  editNodeAnswers?: Observable<Node>[];
}

const PUMPHOUSE_RELAYS = [DeviceRole.Heater, DeviceRole.HeatTape].map(
  (role) =>
    ({ id: role, zoneId: PUMPHOUSE.id, role, rulesEnabled: true }) as Device,
);

function renderDialog(
  purpose: NodeZonePurpose,
  zones: Zone[],
  {
    zoneId = 'z1',
    nodeFields = {},
    otherNodes = [],
    devices = PUMPHOUSE_RELAYS,
    editNodeAnswers,
  }: DialogSetting = {},
) {
  const node = {
    id: 'n1',
    slug: 'sim-pi',
    displayName: 'sim-pi',
    zoneId,
    status: NodeStatus.Admitted,
    latestReadingAt: null,
    deviceCount: 0,
    capabilities: { sensors: [{ sensorId: 'probe-1' }] },
    ...nodeFields,
  } as Node;
  const liveNode = signal(node);
  const liveNodes = signal<readonly Node[]>([node, ...otherNodes]);
  const liveDevices = signal<readonly Device[]>(devices);
  const liveZones = signal<readonly Zone[]>(zones);
  const areSourcesCurrent = signal(true);
  const close = vi.fn();
  const editNode = vi.fn().mockReturnValue(of(node));
  editNodeAnswers?.forEach((answer) => editNode.mockReturnValueOnce(answer));
  const admitNode = vi.fn().mockReturnValue(of(node));
  TestBed.configureTestingModule({
    imports: [NodeZoneDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { editNode, admitNode } },
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: MAT_DIALOG_DATA,
        useValue: {
          node: liveNode,
          zones: liveZones,
          nodes: liveNodes,
          devices: liveDevices,
          areSourcesCurrent,
          purpose,
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(NodeZoneDialog);
  fixture.detectChanges();
  const component = fixture.componentInstance as unknown as {
    zoneChoice: { setValue(zoneId: string | null): void };
    isNoZoneOffered: boolean;
  };
  const dialog = fixture.nativeElement as HTMLElement;
  return {
    dialog,
    close,
    editNode,
    admitNode,
    isNoZoneOffered: component.isNoZoneOffered,
    choose(zoneId: string | null) {
      component.zoneChoice.setValue(zoneId);
      fixture.detectChanges();
    },
    acceptSensorLoss() {
      dialog.querySelector<HTMLInputElement>('mat-checkbox input')?.click();
      fixture.detectChanges();
    },
    isSensorLossTicked: () =>
      dialog.querySelector<HTMLInputElement>('mat-checkbox input')?.checked ??
      false,
    pushDevices(pushed: readonly Device[]) {
      liveDevices.set(pushed);
      fixture.detectChanges();
    },
    pushNode(fields: Partial<Node>) {
      liveNode.set({ ...liveNode(), ...fields });
      fixture.detectChanges();
    },
    fallBehind() {
      areSourcesCurrent.set(false);
      fixture.detectChanges();
    },
    pressSave() {
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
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
      { zoneId: null },
    );

    choose('z2');
    findSubmit()?.click();

    expect(admitNode).toHaveBeenCalledWith('n1', { zoneId: 'z2' });
  });

  it('admits a node already in a zone into that zone, offering no "No zone yet"', () => {
    const { admitNode, findSubmit, isNoZoneOffered } = renderDialog(
      'admit',
      [GREENHOUSE, SEED_ROOM],
      { zoneId: 'z2', nodeFields: { status: NodeStatus.Pending } },
    );

    expect(isNoZoneOffered).toBe(false);

    findSubmit()?.click();

    expect(admitNode).toHaveBeenCalledWith('n1', { zoneId: 'z2' });
  });

  it('admits the node into no zone when that is the choice', () => {
    const { admitNode, findSubmit } = renderDialog(
      'admit',
      [GREENHOUSE, SEED_ROOM],
      { zoneId: null },
    );

    findSubmit()?.click();

    expect(admitNode).toHaveBeenCalledWith('n1', {});
  });

  describe("taking a zone's only reporting node away", () => {
    const reportingInPumphouse = {
      zoneId: PUMPHOUSE.id,
      nodeFields: {
        latestReadingAt: '2026-11-20T21:13:00.000Z',
        deviceCount: 2,
      },
    };

    it('names the roles left with no sensor and will not save until that is accepted', () => {
      const { dialog, editNode, choose, acceptSensorLoss, findSubmit } =
        renderDialog('move', [PUMPHOUSE, SEED_ROOM], reportingInPumphouse);

      choose('z2');

      expect(dialog.textContent).toContain(
        "Pumphouse's Heater and Heat tape will be left with no sensor.",
      );
      expect(dialog.textContent).toContain(
        'Leave Heater and Heat tape with no sensor',
      );
      expect(findSubmit()?.disabled).toBe(true);

      acceptSensorLoss();
      findSubmit()?.click();

      expect(editNode).toHaveBeenCalledWith('n1', {
        zoneId: 'z2',
        acknowledgedRolesLeftWithNoSensor: {
          zoneId: PUMPHOUSE.id,
          roles: [DeviceRole.Heater, DeviceRole.HeatTape],
        },
      });
    });

    it('says the relays stay behind', () => {
      const { dialog, choose } = renderDialog(
        'move',
        [PUMPHOUSE, SEED_ROOM],
        reportingInPumphouse,
      );

      choose('z2');

      expect(dialog.textContent).toContain(
        'Its relays do not move with it: each stays in the zone it is in now.',
      );
    });

    it('asks nothing more while another node still feeds the zone', () => {
      const patji = {
        id: 'n2',
        slug: 'patji',
        zoneId: PUMPHOUSE.id,
        status: NodeStatus.Admitted,
        latestReadingAt: '2026-11-20T21:13:00.000Z',
      } as Node;
      const { dialog, choose, findSubmit } = renderDialog(
        'move',
        [PUMPHOUSE, SEED_ROOM],
        { ...reportingInPumphouse, otherNodes: [patji] },
      );

      choose('z2');

      expect(dialog.textContent).not.toContain('left with no sensor');
      expect(findSubmit()?.disabled).toBe(false);
    });
  });

  describe('while it is open', () => {
    const reportingInPumphouse = {
      zoneId: PUMPHOUSE.id,
      nodeFields: { latestReadingAt: '2026-11-20T21:13:00.000Z' },
    };

    it('warns once a relay under rules is pushed into the zone it leaves, and waits for the tick', () => {
      const { dialog, choose, pushDevices, findSubmit } = renderDialog(
        'move',
        [PUMPHOUSE, SEED_ROOM],
        { ...reportingInPumphouse, devices: [] },
      );
      choose('z2');
      expect(dialog.textContent).not.toContain('left with no sensor');
      expect(findSubmit()?.disabled).toBe(false);

      pushDevices([PUMPHOUSE_RELAYS[0]]);

      expect(dialog.textContent).toContain(
        "Pumphouse's Heater will be left with no sensor.",
      );
      expect(findSubmit()?.disabled).toBe(true);
    });

    it('clears the tick when the roles it names change', () => {
      const {
        choose,
        acceptSensorLoss,
        isSensorLossTicked,
        pushDevices,
        findSubmit,
      } = renderDialog('move', [PUMPHOUSE, SEED_ROOM], {
        ...reportingInPumphouse,
        devices: [PUMPHOUSE_RELAYS[0]],
      });
      choose('z2');
      acceptSensorLoss();
      expect(isSensorLossTicked()).toBe(true);
      expect(findSubmit()?.disabled).toBe(false);

      pushDevices(PUMPHOUSE_RELAYS);

      expect(isSensorLossTicked()).toBe(false);
      expect(findSubmit()?.disabled).toBe(true);
    });

    it('checks the zone the node is really in after it was moved elsewhere', () => {
      const { dialog, choose, pushNode } = renderDialog(
        'move',
        [GREENHOUSE, PUMPHOUSE, SEED_ROOM],
        { ...reportingInPumphouse, zoneId: 'z1' },
      );
      choose('z2');
      expect(dialog.textContent).not.toContain('left with no sensor');

      pushNode({ zoneId: PUMPHOUSE.id });

      expect(dialog.textContent).toContain(
        "Pumphouse's Heater and Heat tape will be left with no sensor.",
      );
    });

    it('will not save while the zones, nodes or relays are out of date', () => {
      const { dialog, choose, fallBehind, findSubmit } = renderDialog(
        'move',
        [PUMPHOUSE, SEED_ROOM],
        { ...reportingInPumphouse, devices: [] },
      );
      choose('z2');

      fallBehind();

      expect(dialog.textContent).toContain(STALE_SOURCES_NOTE);
      expect(findSubmit()?.disabled).toBe(true);
    });

    it('clears the tick when the zone left changes, even with the same roles', () => {
      const shed = { ...PUMPHOUSE, id: 'z-shed', displayName: 'Shed' };
      const shedRelays = PUMPHOUSE_RELAYS.map((relay) => ({
        ...relay,
        zoneId: shed.id,
      }));
      const {
        dialog,
        choose,
        acceptSensorLoss,
        isSensorLossTicked,
        pushNode,
        pushDevices,
      } = renderDialog('move', [PUMPHOUSE, SEED_ROOM, shed], {
        ...reportingInPumphouse,
        devices: [...PUMPHOUSE_RELAYS, ...shedRelays],
      });
      choose('z2');
      acceptSensorLoss();
      pushDevices([...PUMPHOUSE_RELAYS, ...shedRelays]);
      expect(isSensorLossTicked()).toBe(true);

      pushNode({ zoneId: shed.id });

      expect(dialog.textContent).toContain("Shed's Heater and Heat tape");
      expect(isSensorLossTicked()).toBe(false);
    });
  });

  describe('when the server refuses the move', () => {
    const refusal = {
      zoneId: PUMPHOUSE.id,
      zoneName: 'Pumphouse',
      roles: [DeviceRole.Heater],
    };
    const refused = throwError(
      () =>
        new HttpErrorResponse({
          status: 409,
          error: {
            code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
            message: 'refused',
            details: refusal,
          },
        }),
    );

    it("shows the server's zone and roles, asks again, and sends that acknowledgement", () => {
      const {
        dialog,
        editNode,
        close,
        choose,
        acceptSensorLoss,
        pressSave,
        findSubmit,
      } = renderDialog('move', [PUMPHOUSE, SEED_ROOM], {
        zoneId: PUMPHOUSE.id,
        nodeFields: { latestReadingAt: '2026-11-20T21:13:00.000Z' },
        devices: [],
        editNodeAnswers: [refused],
      });
      choose('z2');
      expect(dialog.textContent).not.toContain('left with no sensor');

      pressSave();

      expect(dialog.textContent).toContain(
        "Pumphouse's Heater will be left with no sensor.",
      );
      expect(close).not.toHaveBeenCalled();
      expect(findSubmit()?.disabled).toBe(true);

      acceptSensorLoss();
      pressSave();

      expect(editNode).toHaveBeenLastCalledWith('n1', {
        zoneId: 'z2',
        acknowledgedRolesLeftWithNoSensor: {
          zoneId: PUMPHOUSE.id,
          roles: [DeviceRole.Heater],
        },
      });
      expect(close).toHaveBeenCalled();
    });

    it('clears the tick when the server refuses an acknowledgement it was sent', () => {
      const {
        choose,
        acceptSensorLoss,
        isSensorLossTicked,
        pressSave,
        findSubmit,
      } = renderDialog('move', [PUMPHOUSE, SEED_ROOM], {
        zoneId: PUMPHOUSE.id,
        nodeFields: { latestReadingAt: '2026-11-20T21:13:00.000Z' },
        devices: [PUMPHOUSE_RELAYS[0]],
        editNodeAnswers: [refused],
      });
      choose('z2');
      acceptSensorLoss();

      pressSave();

      expect(isSensorLossTicked()).toBe(false);
      expect(findSubmit()?.disabled).toBe(true);
    });
  });
});
