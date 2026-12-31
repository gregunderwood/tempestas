import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { NEVER, isObservable, of, type Observable } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import {
  NodeStatus,
  type Node,
  type SystemStatus,
  type Zone,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { HubContextService } from '../../core/hub-context.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushNode,
  type FakeRealtime,
} from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import type { NodeZoneDialogData } from './node-zone-dialog';
import { NodesPage } from './nodes-page';

function node(overrides: Partial<Node> = {}): Node {
  return {
    id: 'patji-id',
    slug: 'patji',
    displayName: 'Pumphouse',
    kind: 'rpi',
    status: NodeStatus.Admitted,
    online: true,
    deviceCount: 2,
    agentName: 'agent-linux',
    agentVersion: '1.2.0',
    contractStanding: 'current',
    ...overrides,
  } as unknown as Node;
}

interface RenderedPage {
  page: HTMLElement;
  realtime: FakeRealtime;
  admittedNodeIds: string[];
  disabledNodeIds: string[];
  openDialog: ReturnType<typeof vi.fn>;
  nodesRequestCount(): number;
  render(): void;
  pressAndRender(buttonText: string): void;
}

function recordNodeIdsInto(
  nodeIds: string[],
): (nodeId: string) => Observable<Node> {
  return (nodeId) => {
    nodeIds.push(nodeId);
    return of(node({ id: nodeId }));
  };
}

function renderNodesPage(
  fetchedNodes: Node[] = [node()],
  zones: Zone[] | Observable<Zone[]> = [],
): RenderedPage {
  const realtime = createFakeRealtime();
  const admittedNodeIds: string[] = [];
  const disabledNodeIds: string[] = [];
  const openDialog = vi.fn(() => ({ afterClosed: () => of(node()) }));
  let nodesRequests = 0;
  TestBed.configureTestingModule({
    imports: [NodesPage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ApiService,
        useValue: {
          fetchNodes: () => {
            nodesRequests += 1;
            return of(fetchedNodes);
          },
          fetchZones: () => (isObservable(zones) ? zones : of(zones)),
          fetchDevices: () => of([]),
          fetchMachineKinds: () => of([]),
          fetchWaitingMachines: () => of([]),
          admitNode: recordNodeIdsInto(admittedNodeIds),
          disableNode: recordNodeIdsInto(disabledNodeIds),
        },
      },
      { provide: MatDialog, useValue: { open: openDialog } },
      { provide: RealtimeService, useValue: realtime },
      {
        provide: HubContextService,
        useValue: { context: signal(null) },
      },
    ],
  });
  const fixture = TestBed.createComponent(NodesPage);
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  return {
    page,
    realtime,
    admittedNodeIds,
    disabledNodeIds,
    openDialog,
    nodesRequestCount: () => nodesRequests,
    render,
    pressAndRender: (buttonText) => {
      findButton(page, buttonText).click();
      render();
    },
  };
}

function cardTexts(page: HTMLElement): string[] {
  return [...page.querySelectorAll('mat-card')].map(
    (card) => card.textContent ?? '',
  );
}

describe('NodesPage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says of each entry whether it is a controller or an agent', () => {
    const { page } = renderNodesPage([
      node({ isController: true }),
      node({ id: 'bench-id', slug: 'bench-pi', isController: false }),
    ]);
    const subtitles = [...page.querySelectorAll('mat-card-subtitle')].map(
      (subtitle) => subtitle.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(subtitles).toEqual([
      'Agent · bench-pi · rpi',
      'Controller · patji · rpi',
    ]);
  });

  it('shows a node going offline and coming back without a reload', () => {
    const { page, realtime, render } = renderNodesPage();
    vi.advanceTimersByTime(1);

    pushNode(realtime, node({ online: false }));
    render();
    expect(cardTexts(page)[0]).toContain('offline');

    vi.advanceTimersByTime(1);
    pushNode(realtime, node({ online: true }));
    render();
    expect(cardTexts(page)[0]).not.toContain('offline');
  });

  it('shows a node that announces itself as pending, with its admit button', () => {
    const { page, realtime, render } = renderNodesPage();
    vi.advanceTimersByTime(1);

    pushNode(
      realtime,
      node({
        id: 'braize-id',
        slug: 'braize',
        displayName: 'braize',
        status: NodeStatus.Pending,
      }),
    );
    render();

    const [braize] = cardTexts(page);
    expect(braize).toContain('pending');
    expect(braize).toContain('Admit');
  });

  it('shows an agent upgrade', () => {
    const { page, realtime, render } = renderNodesPage();
    vi.advanceTimersByTime(1);

    pushNode(realtime, node({ agentVersion: '1.3.0' }));
    render();

    expect(cardTexts(page)[0]).toContain('agent-linux 1.3.0');
  });

  it('admits a pending node, then fetches the nodes again', () => {
    const rendered = renderNodesPage([
      node({ id: 'braize-id', status: NodeStatus.Pending }),
    ]);
    rendered.pressAndRender('Admit');
    expect(rendered.admittedNodeIds).toEqual(['braize-id']);
    expect(rendered.nodesRequestCount()).toBe(2);
  });

  it('asks which zone to admit a node into once a zone exists', () => {
    const greenhouse = { id: 'z1', slug: 'greenhouse' } as Zone;
    const rendered = renderNodesPage(
      [node({ id: 'braize-id', status: NodeStatus.Pending })],
      [greenhouse],
    );

    rendered.pressAndRender('Admit');

    expect(rendered.admittedNodeIds).toEqual([]);
    const [[, dialogConfig]] = rendered.openDialog.mock.calls as unknown as [
      [unknown, { data: NodeZoneDialogData }],
    ];
    expect(dialogConfig.data.purpose).toBe('admit');
    expect(dialogConfig.data.zones()).toEqual([greenhouse]);
    expect(dialogConfig.data.node().id).toBe('braize-id');
    expect(rendered.nodesRequestCount()).toBe(2);
  });

  it('holds Admit until the zones have loaded, so it never admits into no zone by mistake', () => {
    const { page } = renderNodesPage(
      [node({ id: 'braize-id', status: NodeStatus.Pending })],
      NEVER,
    );

    expect(findButton(page, 'Admit').disabled).toBe(true);
  });

  it('offers no change on a follower, and says which controller to make it on', () => {
    const { page, realtime, render } = renderNodesPage([
      node({ id: 'braize-id', status: NodeStatus.Pending }),
      node(),
    ]);
    realtime.status.set({
      isLeading: false,
      leaderName: 'north-leader',
    } as SystemStatus);
    render();

    expect(cardTexts(page)).toHaveLength(2);
    expect(page.querySelectorAll('button')).toHaveLength(0);
    expect(page.textContent).toContain('changes are made, on north-leader.');
  });

  it('says of a pending node on a follower only what this controller knows', () => {
    const { page, realtime, render } = renderNodesPage([
      node({ id: 'braize-id', status: NodeStatus.Pending }),
    ]);
    expect(cardTexts(page)[0]).toContain('Receiving no commands');

    realtime.status.set({
      isLeading: false,
      leaderName: 'north-leader',
    } as SystemStatus);
    render();

    const [braize] = cardTexts(page);
    expect(braize).toContain(
      "This controller does not record this agent's readings yet. Whether it is admitted is decided on north-leader.",
    );
    expect(braize).not.toContain('Receiving no commands');
    expect(page.querySelector('.temp-warn')).toBeNull();
  });

  it('says nothing of following on the leader', () => {
    const { page, realtime, render } = renderNodesPage();
    realtime.status.set({ isLeading: true } as SystemStatus);
    render();

    expect(page.textContent).not.toContain('follower');
    expect(findButton(page, 'Disable').disabled).toBe(false);
  });

  it('disables an admitted node, then fetches the nodes again', () => {
    const rendered = renderNodesPage([node({ id: 'patji-id' })]);
    rendered.pressAndRender('Disable');
    expect(rendered.disabledNodeIds).toEqual(['patji-id']);
    expect(rendered.nodesRequestCount()).toBe(2);
  });

  it('says which release a node could be updated to', () => {
    const { page } = renderNodesPage([
      node({ agentVersion: '1.1.3', availableUpdate: '1.1.4' }),
    ]);
    vi.advanceTimersByTime(1);

    expect(page.querySelector('.temp-update-available')?.textContent).toBe(
      '1.1.4 available',
    );
  });

  it('says nothing when there is no newer release', () => {
    const { page } = renderNodesPage([node({ availableUpdate: null })]);
    vi.advanceTimersByTime(1);

    expect(page.querySelector('.temp-update-available')).toBeNull();
  });
});
