import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import {
  WaitingBoxState,
  type BoxKindOffer,
  type HubSiteContext,
  type SystemStatus,
  type WaitingBox,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushWaitingBoxes,
} from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import { kindOffers, NOT_SERVED_REASON, waitingBox } from './add-box-fixtures';
import { AddBoxPanel } from './add-box-panel';

interface PanelOptions {
  offers?: BoxKindOffer[];
  boxes?: WaitingBox[];
  isFollower?: boolean;
  isThroughHub?: boolean;
}

function renderPanel({
  offers = kindOffers(),
  boxes = [],
  isFollower = false,
  isThroughHub = false,
}: PanelOptions = {}) {
  const realtime = createFakeRealtime({
    status: signal({ isLeading: !isFollower } as SystemStatus),
  });
  const cancelBox = vi.fn(() => of(undefined));
  const open = vi.fn(() => ({ afterClosed: () => of(undefined) }));
  TestBed.configureTestingModule({
    imports: [AddBoxPanel],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: ApiService,
        useValue: {
          fetchBoxKinds: () => of(offers),
          fetchWaitingBoxes: () => of(boxes),
          cancelBox,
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
  const fixture = TestBed.createComponent(AddBoxPanel);
  fixture.componentRef.setInput('nodes', []);
  fixture.detectChanges();
  return {
    panel: fixture.nativeElement as HTMLElement,
    realtime,
    cancelBox,
    open,
    render: () => {
      TestBed.tick();
      fixture.detectChanges();
    },
  };
}

describe('AddBoxPanel', () => {
  it('opens Add box on the leader', () => {
    const { panel, open } = renderPanel();
    findButton(panel, 'Add box').click();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('says why no box can be added when the join command is not served', () => {
    const { panel } = renderPanel({ offers: kindOffers(NOT_SERVED_REASON) });
    expect(findButton(panel, 'Add box').disabled).toBe(true);
    expect(panel.textContent).toContain(NOT_SERVED_REASON);
  });

  it.each([
    ['a follower', { isFollower: true }, 'on the leader’s dashboard'],
    ['the hub', { isThroughHub: true }, 'on its LAN'],
  ])('offers nothing to press through %s', (_where, options, note) => {
    const { panel } = renderPanel({ ...options, boxes: [waitingBox()] });
    expect(panel.textContent).toContain(note);
    expect(panel.textContent).toContain('bench-box');
    expect(panel.querySelector('button')).toBeNull();
  });

  it('follows the waiting boxes without a reload', () => {
    vi.useFakeTimers();
    try {
      const { panel, realtime, render } = renderPanel();
      expect(panel.textContent).not.toContain('Waiting to join');
      vi.advanceTimersByTime(1);

      pushWaitingBoxes(realtime, [waitingBox()]);
      render();
      expect(panel.textContent).toContain('Its code works until');

      pushWaitingBoxes(realtime, [
        waitingBox({ state: WaitingBoxState.AwaitingHello }),
      ]);
      render();
      expect(panel.textContent).toContain('Waiting for its first hello');

      pushWaitingBoxes(realtime, []);
      render();
      expect(panel.textContent).not.toContain('bench-box');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says which node a waiting box replaces, and that it stays until then', () => {
    const { panel } = renderPanel({
      boxes: [waitingBox({ replacesNode: true })],
    });
    expect(panel.textContent).toContain(
      'It replaces the node bench-box, which stays as it is until then',
    );
  });

  it('cancels a waiting box', () => {
    const { panel, cancelBox } = renderPanel({ boxes: [waitingBox()] });
    findButton(panel, 'Cancel').click();
    expect(cancelBox).toHaveBeenCalledWith('bench-box-id');
  });
});
