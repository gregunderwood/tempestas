import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import {
  WaitingMachineState,
  type MachineKindOffer,
  type HubSiteContext,
  type SystemStatus,
  type WaitingMachine,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushWaitingMachines,
} from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import {
  kindOffers,
  NOT_SERVED_REASON,
  waitingMachine,
} from './add-hardware-fixtures';
import { AddHardwarePanel } from './add-hardware-panel';

interface PanelOptions {
  offers?: MachineKindOffer[];
  machines?: WaitingMachine[];
  isFollower?: boolean;
  isThroughHub?: boolean;
}

function renderPanel({
  offers = kindOffers(),
  machines = [],
  isFollower = false,
  isThroughHub = false,
}: PanelOptions = {}) {
  const realtime = createFakeRealtime({
    status: signal({
      isLeading: !isFollower,
      leaderName: isFollower ? 'north-leader' : undefined,
    } as SystemStatus),
  });
  const cancelMachine = vi.fn(() => of(undefined));
  const open = vi.fn(() => ({ afterClosed: () => of(undefined) }));
  TestBed.configureTestingModule({
    imports: [AddHardwarePanel],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: ApiService,
        useValue: {
          fetchMachineKinds: () => of(offers),
          fetchWaitingMachines: () => of(machines),
          cancelMachine,
        },
      },
      { provide: MatDialog, useValue: { open } },
      { provide: RealtimeService, useValue: realtime },
      {
        provide: HubContextService,
        useValue: {
          context: signal(isThroughHub ? ({} as HubSiteContext) : null),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(AddHardwarePanel);
  fixture.componentRef.setInput('nodes', []);
  fixture.detectChanges();
  return {
    panel: fixture.nativeElement as HTMLElement,
    realtime,
    cancelMachine,
    open,
    render: () => {
      TestBed.tick();
      fixture.detectChanges();
    },
  };
}

describe('AddHardwarePanel', () => {
  it('opens Add hardware on the leader', () => {
    const { panel, open } = renderPanel();
    findButton(panel, 'Add hardware').click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('says why no machine can be added when the join command is not served', () => {
    const { panel } = renderPanel({ offers: kindOffers(NOT_SERVED_REASON) });
    expect(findButton(panel, 'Add hardware').disabled).toBe(true);
    expect(panel.textContent).toContain(NOT_SERVED_REASON);
  });

  it.each([
    ['on a follower', { isFollower: true }],
    ['through the hub', { isThroughHub: true }],
  ])(
    'shows the waiting machines but nothing to press %s',
    (_where, options) => {
      const { panel } = renderPanel({
        ...options,
        machines: [waitingMachine()],
      });
      expect(panel.textContent).toContain('bench-machine');
      expect(panel.querySelector('button')).toBeNull();
    },
  );

  it('says on a follower that hardware is added on the leader', () => {
    const { panel } = renderPanel({ isFollower: true });
    expect(panel.textContent).toContain('Hardware is added on north-leader');
  });

  it('says through the hub where machines are added', () => {
    const { panel } = renderPanel({ isThroughHub: true });
    expect(panel.textContent).toContain('on its LAN');
  });

  it('follows the waiting machines without a reload', () => {
    vi.useFakeTimers();
    try {
      const { panel, realtime, render } = renderPanel();
      expect(panel.textContent).not.toContain('Waiting to join');
      vi.advanceTimersByTime(1);

      pushWaitingMachines(realtime, [waitingMachine()]);
      render();
      expect(panel.textContent).toContain('Its code works until');

      pushWaitingMachines(realtime, [
        waitingMachine({ state: WaitingMachineState.AwaitingHello }),
      ]);
      render();
      expect(panel.textContent).toContain('Waiting for its first hello');

      pushWaitingMachines(realtime, []);
      render();
      expect(panel.textContent).not.toContain('bench-machine');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says which node a waiting machine replaces, and that it stays until then', () => {
    const { panel } = renderPanel({
      machines: [waitingMachine({ replacesNode: true })],
    });
    expect(panel.textContent).toContain(
      'It replaces the agent bench-machine, which stays as it is until then',
    );
  });

  it('cancels a waiting machine', () => {
    const { panel, cancelMachine } = renderPanel({
      machines: [waitingMachine()],
    });
    findButton(panel, 'Cancel').click();
    expect(cancelMachine).toHaveBeenCalledWith('bench-machine-id');
  });
});
