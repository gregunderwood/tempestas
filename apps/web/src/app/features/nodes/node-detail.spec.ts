import { TestBed } from '@angular/core/testing';
import {
  ApplicationRef,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import {
  NEVER,
  isObservable,
  of,
  Subject,
  throwError,
  type Observable,
} from 'rxjs';
import type {
  DayNightStats,
  Device,
  Node,
  QuietSensor,
  NodeConfigurationRequest,
  NodeRebootRequest,
  NodeConfigurationSend,
  Reading,
  SystemStatus,
  ReadingStats,
  SegmentStats,
  SensorCalibration,
  Zone,
} from '@tempestas/domain';
import {
  CalibrationMethod,
  NO_CONFIGURATION_SUMMARY,
  NodeConfigurationOutcome,
  NO_UPDATE_SUMMARY,
  NodeStatus,
  NodeUpdateOutcome,
  type NodeUpdate,
  type NodeUpdateRequest,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushCalibrations,
  pushNode,
  type FakeRealtime,
} from '../../testing/fake-realtime';
import type { NodeZoneDialogData } from './node-zone-dialog';
import { NodeDetail, STATS_REFRESH_THROTTLE_MILLISECONDS } from './node-detail';
import {
  boardReport,
  configurationSend,
  configurationSummary,
} from './node-configuration-fixtures';
import { PageHeading } from '../../core/page-heading';

const PAST_BOUNDARY_AND_SLACK_MILLISECONDS = 61_500;
const THROTTLE_WINDOW_AND_BOUNDARY_TIMEOUT = 2;
const SCREEN_OPENED_AT = new Date('2026-09-10T22:39:50.000Z');
const BROWSER_CLOCK_AHEAD_MILLISECONDS = 60 * 60 * 1000;
const TEN_SECONDS_MILLISECONDS = 10_000;

const inProgressUpdate: NodeUpdate = {
  id: 'update-1',
  fromVersion: '1.1.0',
  toVersion: '1.1.1',
  isRollBack: false,
  lastState: null,
  outcome: NodeUpdateOutcome.InProgress,
  reason: null,
  startedAt: '2026-09-10T22:40:00.000Z',
  finishedAt: null,
};

let statsRequestCount = 0;
let realtime: FakeRealtime;

function reading(overrides: Partial<Reading> = {}): Reading {
  return {
    id: 'r1',
    nodeId: 'elantris',
    sensorId: 'scd4x-0',
    temperature: 23.8,
    humidity: 63,
    co2: 481,
    createdAt: '2026-09-10T22:39:46.000Z',
    ...overrides,
  };
}

function populatedStats(): ReadingStats {
  return {
    min: {
      temperature: reading({ temperature: 17.5 }),
      humidity: reading({ humidity: 54.9 }),
      co2: reading({ co2: 479 }),
    },
    max: {
      temperature: reading({ temperature: 23.8 }),
      humidity: reading({ humidity: 77.5 }),
      co2: reading({ co2: 866 }),
    },
    average: { temperature: 21.8, humidity: 66.4, co2: 584 },
    from: '2026-09-10T13:30:00.000Z',
    to: '2026-09-10T22:39:00.000Z',
  };
}

function emptyStats(): ReadingStats {
  return {
    min: { temperature: null, humidity: null, co2: null },
    max: { temperature: null, humidity: null, co2: null },
    average: { temperature: null, humidity: null, co2: null },
    from: '2026-09-10T01:30:00.000Z',
    to: '2026-09-10T13:30:00.000Z',
  };
}

function segment(
  kind: 'day' | 'night',
  inProgress: boolean,
  stats: ReadingStats,
): SegmentStats {
  return {
    kind,
    inProgress,
    from: '2026-09-10T13:30:00.000Z',
    to: '2026-09-10T22:39:00.000Z',
    stats,
  };
}

function dayNight(overrides: Partial<DayNightStats> = {}): DayNightStats {
  return {
    // Oldest first, ending with the period still running.
    periods: [
      segment('day', false, populatedStats()),
      segment('night', false, emptyStats()),
      segment('day', true, populatedStats()),
    ],
    nextBoundary: '2026-09-11T01:30:00.000Z',
    daylight: {
      startTime: '06:30',
      endTime: '18:30',
      timezone: 'America/Vancouver',
    },
    ...overrides,
  };
}

function node(overrides: Partial<Node> = {}): Node {
  return {
    id: 'n1',
    slug: 'elantris',
    displayName: 'elantris',
    kind: 'rpi',
    status: NodeStatus.Admitted,
    online: true,
    availableUpdate: null,
    updateSummary: NO_UPDATE_SUMMARY,
    configuration: NO_CONFIGURATION_SUMMARY,
    capabilities: {},
    board: null,
    lastReboot: null,
    ...overrides,
  } as unknown as Node;
}

function device(overrides: Partial<Device> = {}): Device {
  return {
    id: 'dev-1',
    nodeId: 'elantris',
    zoneId: 'z1',
    name: 'CO2 Generator',
    description: null,
    gpio: 5,
    onDelayDuration: 300,
    onAt: null,
    offAt: null,
    onLevel: 0,
    rulesEnabled: true,
    role: 'co2_generator',
    inputBtuPerHour: null,
    isOn: false,
    canTurnOn: true,
    canTurnOnAt: null,
    ...overrides,
  } as Device;
}

function renderNodeDetail(
  options: {
    stats?: DayNightStats;
    latest?: Reading[];
    live?: Record<string, Reading>;
    devices?: Device[] | Observable<Device[]>;
    node?: Node;
    fetchNode?: () => Node;
    slug?: string;
    updateNode?: (id: string, request: NodeUpdateRequest) => Observable<Node>;
    quietSensors?: QuietSensor[];
    zones?: Zone[] | Observable<Zone[]>;
    sendNodeConfiguration?: (
      id: string,
      confirmed: NodeConfigurationRequest,
    ) => Observable<Node>;
    fetchNodeConfigurations?: (
      id: string,
    ) => Observable<NodeConfigurationSend[]>;
    calibrations?: SensorCalibration[];
    rebootNode?: (id: string, shown: NodeRebootRequest) => Observable<Node>;
  } = {},
): HTMLElement {
  statsRequestCount = 0;
  realtime = createFakeRealtime({
    readings: signal(options.live ?? {}),
    status: signal(statusWith(options.quietSensors ?? [])),
  });
  // Some tests render twice, and TestBed refuses to be reconfigured once instantiated.
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [NodeDetail],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ApiService,
        useValue: {
          fetchNodes: () =>
            of([options.fetchNode?.() ?? options.node ?? node()]),
          fetchLatestReadings: () => of(options.latest ?? [reading()]),
          fetchDayNightStats: () => {
            statsRequestCount++;
            return of(options.stats ?? dayNight());
          },
          fetchDevices: () => {
            const devices = options.devices ?? [];
            return isObservable(devices) ? devices : of(devices);
          },
          fetchZones: () => {
            const zones = options.zones ?? [];
            return isObservable(zones) ? zones : of(zones);
          },
          updateNode: options.updateNode,
          rebootNode: options.rebootNode,
          sendNodeConfiguration: options.sendNodeConfiguration,
          fetchNodeConfigurations:
            options.fetchNodeConfigurations ?? (() => of([])),
          fetchCalibrations: () => of(options.calibrations ?? []),
        },
      },
      {
        provide: RealtimeService,
        useValue: realtime,
      },
    ],
  });
  const fixture = TestBed.createComponent(NodeDetail);
  fixture.componentRef.setInput('slug', options.slug ?? 'elantris');
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

function statusWith(quietSensors: QuietSensor[]): SystemStatus {
  return {
    at: '2026-09-10T22:40:00.000Z',
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors,
    staleControls: [],
    stuckOnControls: [],
    nodesOnline: 1,
    nodesTotal: 1,
    nodesPending: 0,
    isLeading: true,
    lastEvaluationAt: '2026-09-10T22:40:00.000Z',
    release: null,
    sentAt: '2026-09-10T22:40:00.000Z',
  };
}

function firstBlockRows(page: HTMLElement): HTMLElement[] {
  const block = page.querySelectorAll('tbody')[0];
  return [...block.querySelectorAll<HTMLElement>('tr:not(.metric)')];
}

function clickButton(page: HTMLElement, label: string): void {
  const button = [...page.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!button) throw new Error(`No "${label}" button on the page`);
  button.click();
}

function zone(overrides: Partial<Zone> = {}): Zone {
  return {
    id: 'z1',
    slug: 'greenhouse',
    displayName: 'Greenhouse',
    rulesConfig: {
      enabledRoles: [],
      sensorPolicy: { default: { source: 'mean' } },
      rules: {},
      timezone: 'America/Vancouver',
    },
    updatedAt: '2026-09-10T22:00:00.000Z',
    ...overrides,
  };
}

function findZoneCard(page: HTMLElement): HTMLElement {
  const card = page.querySelector<HTMLElement>('.zone-card');
  if (!card) throw new Error('No zone card on the page');
  return card;
}

function findChangeZoneButton(page: HTMLElement): HTMLButtonElement {
  const button = [...findZoneCard(page).querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.includes('Change zone'),
  );
  if (!button) throw new Error('No Change zone button');
  return button;
}

describe('NodeDetail zone', () => {
  it('names the zone the node is in', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: [zone()],
    });

    expect(findZoneCard(page).textContent).toContain('In Greenhouse');
  });

  it('says a pending node in a zone feeds none of its rules yet', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1', status: NodeStatus.Pending }),
      zones: [zone()],
    });

    expect(findZoneCard(page).textContent).toContain(
      'its readings are dropped until it is admitted',
    );
    expect(findZoneCard(page).textContent).not.toContain(
      "count for that zone's rules",
    );
  });

  it('says plainly when the node is in no zone', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: null }),
      zones: [zone()],
    });

    expect(findZoneCard(page).textContent).toContain('In no zone');
  });

  it('sends a person to the zones page when no zone exists yet', () => {
    const page = renderNodeDetail({ node: node({ zoneId: null }), zones: [] });

    expect(findZoneCard(page).textContent).toContain('Create a zone');
    expect(findChangeZoneButton(page).disabled).toBe(true);
  });

  it('waits for the zones before saying the node is in none, or that none exist', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: NEVER,
    });

    expect(findZoneCard(page).textContent).not.toContain('In no zone');
    expect(findZoneCard(page).textContent).not.toContain('Create a zone');
    expect(findChangeZoneButton(page).disabled).toBe(true);
  });

  it('holds Change zone until the relays load, since the no-sensor warning reads them', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: [zone(), zone({ id: 'z2', slug: 'seed-room' })],
      devices: NEVER,
    });

    expect(findChangeZoneButton(page).disabled).toBe(true);
  });

  it('says the relays could not load rather than moving the node without them', () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: [zone(), zone({ id: 'z2', slug: 'seed-room' })],
      devices: throwError(() => new Error('503')),
    });

    expect(findZoneCard(page).textContent).toContain(
      'The zones, agents or relays are not up to date, so Change zone waits for them.',
    );
    expect(findChangeZoneButton(page).disabled).toBe(true);
  });

  it('holds Change zone while the socket is down, since pushes are being missed', async () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: [zone(), zone({ id: 'z2', slug: 'seed-room' })],
    });
    expect(findChangeZoneButton(page).disabled).toBe(false);

    realtime.connected.set(false);
    await TestBed.inject(ApplicationRef).whenStable();

    expect(findChangeZoneButton(page).disabled).toBe(true);
    expect(findZoneCard(page).textContent).toContain(
      'The zones, agents or relays are not up to date, so Change zone waits for them.',
    );
  });

  it('offers no zone change on a follower, which writes no policy', async () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1' }),
      zones: [zone()],
    });

    realtime.status.set({
      isLeading: false,
      leaderName: 'north-leader',
    } as SystemStatus);
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).toContain('changes are made, on north-leader.');
    expect(page.textContent).not.toContain('Calibrate on the Sensors page');
    expect(findZoneCard(page).textContent).toContain('In Greenhouse');
    expect(findZoneCard(page).textContent).toContain(
      'Only the leader moves an agent between zones.',
    );
    expect(findZoneCard(page).textContent).not.toContain('Change zone');
  });

  it('does not say on a follower that a node pending here waits to be admitted', async () => {
    const page = renderNodeDetail({
      node: node({ zoneId: 'z1', status: NodeStatus.Pending }),
      zones: [zone()],
    });

    realtime.status.set({ isLeading: false } as SystemStatus);
    await TestBed.inject(ApplicationRef).whenStable();

    expect(findZoneCard(page).textContent).toContain(
      'this controller does not record its readings.',
    );
    expect(findZoneCard(page).textContent).not.toContain('admitted');
  });

  it('opens the zone choice for this node, to move it', () => {
    const shownNode = node({ zoneId: 'z1' });
    const page = renderNodeDetail({
      node: shownNode,
      zones: [zone(), zone({ id: 'z2', slug: 'seed-room' })],
    });
    const open = vi
      .spyOn(TestBed.inject(MatDialog), 'open')
      .mockReturnValue({ afterClosed: () => of(undefined) } as never);

    findChangeZoneButton(page).click();

    const dialogData = open.mock.calls[0][1]?.data as NodeZoneDialogData;
    expect(dialogData.purpose).toBe('move');
    expect(dialogData.node().id).toBe(shownNode.id);
    expect(dialogData.areSourcesCurrent()).toBe(true);
  });
});

describe('NodeDetail', () => {
  it('sends a confirmed update for this node', async () => {
    const updateNode = vi.fn<
      (id: string, request: NodeUpdateRequest) => Observable<Node>
    >((nodeId) => of(node({ id: nodeId })));
    const page = renderNodeDetail({
      node: node({ availableUpdate: '1.1.1' }),
      updateNode,
    });

    clickButton(page, 'Update to 1.1.1');
    await TestBed.inject(ApplicationRef).whenStable();
    clickButton(page, 'Update to 1.1.1');

    expect(updateNode).toHaveBeenCalledWith('n1', { version: '1.1.1' });
  });

  it('sends the configuration the card showed, for this node', async () => {
    const sendNodeConfiguration = vi.fn<
      (id: string, confirmed: NodeConfigurationRequest) => Observable<Node>
    >((nodeId) => of(node({ id: nodeId })));
    const page = renderNodeDetail({
      node: node({ configuration: configurationSummary() }),
      sendNodeConfiguration,
    });

    clickButton(page, 'Send to agent');
    await TestBed.inject(ApplicationRef).whenStable();
    clickButton(page, 'Send');

    expect(sendNodeConfiguration).toHaveBeenCalledWith('n1', {
      sensor: { kind: 'scd4x' },
      lines: [{ pin: 20, failsafe: 1 }],
      deadManS: null,
      boardSettings: null,
    });
  });

  it('orders one reboot, and waits for the node to show it', async () => {
    const rebootNode = vi.fn<
      (id: string, shown: NodeRebootRequest) => Observable<Node>
    >(() => new Subject());
    const page = renderNodeDetail({
      node: node({ board: boardReport() }),
      rebootNode,
    });

    clickButton(page, 'Reboot');
    await TestBed.inject(ApplicationRef).whenStable();
    expect(rebootNode).not.toHaveBeenCalled();

    clickButton(page, 'Reboot now');
    await TestBed.inject(ApplicationRef).whenStable();

    expect(rebootNode).toHaveBeenCalledExactlyOnceWith('n1', {
      hostBootId: 'host-boot-1',
    });
    expect(page.textContent).toContain('elantris is rebooting');
  });

  it('offers the reboot again when ordering it fails', async () => {
    const answer = new Subject<Node>();
    const page = renderNodeDetail({
      node: node({ board: boardReport() }),
      rebootNode: () => answer,
    });

    clickButton(page, 'Reboot');
    await TestBed.inject(ApplicationRef).whenStable();
    clickButton(page, 'Reboot now');
    answer.error(new Error('409'));
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('is rebooting');
    clickButton(page, 'Reboot');
  });

  it("lists the node's sends once it has one", async () => {
    const fetchNodeConfigurations = vi.fn(() =>
      of([
        configurationSend({ id: 'send-2', revision: 2 }),
        configurationSend(),
      ]),
    );
    const page = renderNodeDetail({
      node: node({
        configuration: configurationSummary({
          lastSend: configurationSend({ id: 'send-2', revision: 2 }),
        }),
      }),
      fetchNodeConfigurations,
    });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(fetchNodeConfigurations).toHaveBeenCalledWith('n1');
    expect(page.textContent).toContain('Revision 2: accepted');
    expect(page.textContent).toContain('Revision 1: accepted');
  });

  it('fetches the sends again when the socket brings a new outcome', async () => {
    const sent = configurationSend({
      outcome: NodeConfigurationOutcome.Sent,
      answeredAt: null,
    });
    const answered = configurationSend();
    let history = [sent];
    const fetchNodeConfigurations = vi.fn(() => of(history));
    const page = renderNodeDetail({
      node: node({ configuration: configurationSummary({ lastSend: sent }) }),
      fetchNodeConfigurations,
    });
    await TestBed.inject(ApplicationRef).whenStable();

    history = [answered];
    pushNode(
      realtime,
      node({ configuration: configurationSummary({ lastSend: answered }) }),
    );
    await TestBed.inject(ApplicationRef).whenStable();

    expect(fetchNodeConfigurations).toHaveBeenCalledTimes(2);
    expect(page.textContent).toContain('Revision 1: accepted');
  });

  async function confirmConfiguration(page: HTMLElement): Promise<void> {
    const appRef = TestBed.inject(ApplicationRef);
    clickButton(page, 'Send to agent');
    await appRef.whenStable();
    clickButton(page, 'Send');
    await appRef.whenStable();
  }

  it('says it is sending a configuration until the node shows the new send', async () => {
    const answer = new Subject<Node>();
    const page = renderNodeDetail({
      node: node({ configuration: configurationSummary() }),
      sendNodeConfiguration: () => answer,
    });

    await confirmConfiguration(page);
    expect(page.textContent).toContain('Sending…');

    pushNode(
      realtime,
      node({
        configuration: configurationSummary({
          lastSend: configurationSend({
            outcome: NodeConfigurationOutcome.Sent,
            answeredAt: null,
          }),
        }),
      }),
    );
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('Sending…');
    expect(page.textContent).toContain('Waiting for elantris to answer');
  });

  it('offers the configuration again when sending it fails', async () => {
    const answer = new Subject<Node>();
    const page = renderNodeDetail({
      node: node({ configuration: configurationSummary() }),
      sendNodeConfiguration: () => answer,
    });

    await confirmConfiguration(page);
    answer.error(new Error('409'));
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('Sending…');
    expect(page.textContent).toContain('Send to agent');
  });

  it('shows the configuration read-only on a follower', async () => {
    const page = renderNodeDetail({
      node: node({ configuration: configurationSummary() }),
    });

    realtime.status.set({ isLeading: false } as SystemStatus);
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('Send to agent');
    expect(page.textContent).not.toContain('Edit sensor');
  });

  async function confirmUpdate(page: HTMLElement): Promise<void> {
    const appRef = TestBed.inject(ApplicationRef);
    clickButton(page, 'Update to 1.1.1');
    await appRef.whenStable();
    clickButton(page, 'Update to 1.1.1');
    await appRef.whenStable();
  }

  it('says it is sending until the node shows the update in progress', async () => {
    const answer = new Subject<Node>();
    const offered = node({ availableUpdate: '1.1.1' });
    let fetched = offered;
    const page = renderNodeDetail({
      node: offered,
      fetchNode: () => fetched,
      updateNode: () => answer,
    });

    await confirmUpdate(page);
    expect(page.textContent).toContain('Sending…');

    fetched = node({
      availableUpdate: '1.1.1',
      updateSummary: {
        ...NO_UPDATE_SUMMARY,
        lastUpdate: inProgressUpdate,
      },
    });
    answer.next(fetched);
    answer.complete();
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('Sending…');
    expect(page.textContent).toContain('Update to 1.1.1:');
  });

  it('offers the button again when the request fails', async () => {
    const answer = new Subject<Node>();
    const page = renderNodeDetail({
      node: node({ availableUpdate: '1.1.1' }),
      updateNode: () => answer,
    });

    await confirmUpdate(page);
    answer.error(new Error('409'));
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.textContent).not.toContain('Sending…');
    expect(page.textContent).toContain('Update to 1.1.1');
  });

  it('names itself in the top bar, with its kind and whether it is online', () => {
    renderNodeDetail({
      node: node({ displayName: 'Greenhouse Pi', online: false }),
    });
    expect(TestBed.inject(PageHeading).text()).toEqual({
      heading: 'Greenhouse Pi',
      subtitle: 'Agent · elantris · rpi · offline',
    });
  });

  it('shows the node going offline in the top bar without a reload', () => {
    renderNodeDetail({ node: node({ displayName: 'Greenhouse Pi' }) });
    pushNode(realtime, node({ displayName: 'Greenhouse Pi', online: false }));
    TestBed.tick();
    expect(TestBed.inject(PageHeading).text().subtitle).toBe(
      'Agent · elantris · rpi · offline',
    );
  });

  it('falls back to its slug in the top bar while the node is unknown', () => {
    renderNodeDetail({ slug: 'braize' });
    expect(TestBed.inject(PageHeading).text()).toEqual({
      heading: 'braize',
      subtitle: '',
    });
  });

  it('shows the current reading as gauges', () => {
    const page = renderNodeDetail();
    expect(page.querySelectorAll('temp-gauge')).toHaveLength(3);
    expect(page.textContent).toContain('23.8');
  });

  it('shows a gauge row per sensor, and only the metrics it has', () => {
    const probe = (sensorId: string, temperature: number) =>
      reading({
        id: sensorId,
        nodeId: 'pumphouse',
        sensorId,
        temperature,
        humidity: null,
        co2: null,
      });
    const temperatureOnly = (sensorId: string) => ({
      sensorId,
      kind: 'ds18b20',
      metrics: ['temperature' as const],
      sampleIntervalMs: 30_000,
    });
    const page = renderNodeDetail({
      slug: 'pumphouse',
      latest: [probe('28-b', 4.2), probe('28-a', 3.1), reading()],
      node: node({
        slug: 'pumphouse',
        capabilities: {
          contractVersion: 1,
          hasRtc: true,
          sensors: [temperatureOnly('28-a'), temperatureOnly('28-b')],
        },
      }),
    });
    const names = [...page.querySelectorAll('.sensor__name')].map((name) =>
      name.textContent?.trim(),
    );
    expect(names).toEqual(['28-a', '28-b']);
    expect(page.querySelectorAll('temp-gauge')).toHaveLength(2);
    expect(page.querySelectorAll('tbody')).toHaveLength(1);
  });

  it('shows min, max and average for each metric', () => {
    const text = renderNodeDetail().textContent ?? '';
    for (const value of ['17.5', '23.8', '21.8', '54.9', '77.5', '584']) {
      expect(text).toContain(value);
    }
  });

  it('shows three alternating periods and no combined figure', () => {
    const page = renderNodeDetail();
    expect(firstBlockRows(page)).toHaveLength(3);
    expect(page.textContent).not.toContain('24 hours');
  });

  it('puts the running period at the top and marks it', () => {
    const rows = firstBlockRows(renderNodeDetail());
    expect(rows[0].classList.contains('running')).toBe(true);
    expect(rows[0].textContent).toContain('Day so far');
    expect(rows[2].classList.contains('running')).toBe(false);
  });

  it('says night so far when the running period is night', () => {
    const page = renderNodeDetail({
      stats: dayNight({
        periods: [
          segment('night', false, populatedStats()),
          segment('day', false, populatedStats()),
          segment('night', true, populatedStats()),
        ],
      }),
    });
    expect(page.querySelector('tr.running')?.textContent).toContain(
      'Night so far',
    );
  });

  it('does not claim a completed period is "last night"', () => {
    expect(renderNodeDetail().textContent).not.toContain('Last night');
  });

  it('shows when an extreme happened, not just what it was', () => {
    expect(renderNodeDetail().querySelectorAll('.at').length).toBeGreaterThan(
      0,
    );
  });

  it('renders an empty period as em-dashes, never zeros', () => {
    const emptyNightBetweenTheDays = firstBlockRows(renderNodeDetail())[1];
    expect(emptyNightBetweenTheDays.textContent).toContain('—');
    expect(emptyNightBetweenTheDays.textContent).not.toMatch(/\b0\b/);
  });

  it('says which daylight boundary it split at', () => {
    const text = renderNodeDetail().textContent ?? '';
    expect(text).toContain('06:30');
    expect(text).toContain('America/Vancouver');
  });

  it('says how many of its sensors are not reporting, and marks each one', () => {
    const page = renderNodeDetail({
      quietSensors: [
        {
          nodeId: 'elantris',
          sensorId: 'scd4x-0',
          lastReadingAt: reading().createdAt,
        },
      ],
    });
    expect(page.querySelector('.quiet-callout')?.textContent).toContain(
      '1 of 1 sensor not reporting',
    );
    const sensor = page.querySelector('.sensor');
    expect(sensor?.classList).toContain('sensor--quiet');
    expect(sensor?.querySelector('.sensor__quiet')?.textContent).toContain(
      'Not reporting since',
    );
    expect(sensor?.querySelector('.taken')).toBeNull();
  });

  it('says why a sensor is not reporting when its node says so', () => {
    const page = renderNodeDetail({
      quietSensors: [
        {
          nodeId: 'elantris',
          sensorId: 'scd4x-0',
          lastReadingAt: reading().createdAt,
          reason: 'PROBE_MISSING',
        },
      ],
    });
    expect(page.querySelector('.sensor__reason')?.textContent).toContain(
      'not found on the 1-wire bus: check its wiring',
    );
  });

  it('raises no callout while every sensor reports', () => {
    const page = renderNodeDetail();
    expect(page.querySelector('.quiet-callout')).toBeNull();
    expect(page.querySelector('.sensor--quiet')).toBeNull();
  });

  // After a day the reading is forgotten, and a missing probe must not vanish from the page with it.
  it('lists a declared sensor with no recent reading as not reporting', () => {
    const page = renderNodeDetail({
      node: node({
        capabilities: {
          contractVersion: 1,
          hasRtc: true,
          sensors: [
            {
              sensorId: 'scd4x-0',
              kind: 'scd4x',
              metrics: ['temperature', 'humidity', 'co2'],
              sampleIntervalMs: 10_000,
            },
            {
              sensorId: 'pipes',
              kind: 'ds18b20',
              metrics: ['temperature'],
              sampleIntervalMs: 10_000,
            },
          ],
        },
      }),
    });
    expect(page.querySelector('.quiet-callout')?.textContent).toContain(
      '1 of 2 sensors not reporting',
    );
    expect(page.querySelector('.sensor--quiet')?.textContent).toContain(
      'no reading in the last day',
    );
  });

  it('prefers a live reading over the fetched one', () => {
    const page = renderNodeDetail({
      live: { 'elantris/scd4x-0': reading({ temperature: 31.4 }) },
    });
    expect(page.textContent).toContain('31.4');
  });

  it('says so plainly when the node has never reported', () => {
    expect(renderNodeDetail({ latest: [] }).textContent).toContain(
      'No readings from this agent',
    );
  });

  it('says so plainly when there are no periods to show', () => {
    const page = renderNodeDetail({ stats: dayNight({ periods: [] }) });
    expect(page.textContent).toContain('No day or night period to show');
  });

  describe('keeping the figures current', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(SCREEN_OPENED_AT);
    });
    afterEach(() => vi.useRealTimers());

    function pushReading(createdAt: string, nodeId = 'elantris'): void {
      realtime.readings.update((readings) => ({
        ...readings,
        [`${nodeId}/scd4x-0`]: reading({ nodeId, createdAt }),
      }));
      TestBed.tick();
    }

    function waitOutThrottle(): void {
      vi.advanceTimersByTime(STATS_REFRESH_THROTTLE_MILLISECONDS);
    }

    it('re-queries once for a burst of new readings, a minute after the first', () => {
      renderNodeDetail();
      expect(statsRequestCount).toBe(1);
      pushReading('2026-09-10T22:40:00.000Z');
      vi.advanceTimersByTime(TEN_SECONDS_MILLISECONDS);
      pushReading('2026-09-10T22:40:10.000Z');
      expect(statsRequestCount).toBe(1);
      waitOutThrottle();
      expect(statsRequestCount).toBe(2);
    });

    it('does not re-query for the readings it opened with', () => {
      renderNodeDetail();
      waitOutThrottle();
      waitOutThrottle();
      expect(statsRequestCount).toBe(1);
    });

    it('re-queries for a new reading even when the browser clock runs ahead of the server', () => {
      vi.setSystemTime(
        SCREEN_OPENED_AT.getTime() + BROWSER_CLOCK_AHEAD_MILLISECONDS,
      );
      renderNodeDetail();
      pushReading('2026-09-10T22:40:00.000Z');
      waitOutThrottle();
      expect(statsRequestCount).toBe(2);
    });

    it('ignores new readings from other nodes', () => {
      renderNodeDetail();
      pushReading('2026-09-10T22:40:00.000Z', 'braize');
      waitOutThrottle();
      expect(statsRequestCount).toBe(1);
    });

    it('re-queries when the period boundary passes', () => {
      vi.setSystemTime(new Date('2026-09-11T01:29:00.000Z'));
      renderNodeDetail();
      expect(statsRequestCount).toBe(1);
      vi.advanceTimersByTime(PAST_BOUNDARY_AND_SLACK_MILLISECONDS);
      expect(statsRequestCount).toBeGreaterThanOrEqual(2);
    });

    // Counts timers, not requests: the subscription is torn down separately, so requests miss a leaked interval.
    it('clears its timers once the screen is gone', () => {
      // Before the fixture's boundary; on the real clock it is past and no timeout is armed.
      vi.setSystemTime(new Date('2026-09-10T23:00:00.000Z'));
      renderNodeDetail();
      pushReading('2026-09-10T23:00:10.000Z');
      expect(vi.getTimerCount()).toBe(THROTTLE_WINDOW_AND_BOUNDARY_TIMEOUT);
      TestBed.resetTestingModule();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('NodeDetail relays', () => {
  it('lists the relays on this node with their pin and role', () => {
    const text = renderNodeDetail({ devices: [device()] }).textContent ?? '';
    expect(text).toContain('CO2 Generator');
    expect(text).toContain('BCM 5');
    expect(text).toContain('co2_generator');
  });

  it('states an energised relay in words', () => {
    const page = renderNodeDetail({ devices: [device({ isOn: true })] });
    expect(page.querySelector('.relay__state')?.textContent?.trim()).toBe('ON');
    expect(page.querySelector('.relay--on')).not.toBeNull();
  });

  it('says whether anything is driving it', () => {
    expect(renderNodeDetail({ devices: [device()] }).textContent).toContain(
      'automatic',
    );
    expect(
      renderNodeDetail({ devices: [device({ rulesEnabled: false })] })
        .textContent,
    ).toContain('manual');
  });

  it('shows the minimum-off hold when one is in force', () => {
    const page = renderNodeDetail({
      devices: [
        device({
          isOn: false,
          canTurnOn: false,
          canTurnOnAt: '2026-09-10T22:05:00.000Z',
        }),
      ],
    });
    expect(page.textContent).toContain('held off until');
    expect(page.textContent).toContain('300s minimum off');
  });

  it('does not claim a hold when the device is free to turn on', () => {
    expect(renderNodeDetail({ devices: [device()] }).textContent).not.toContain(
      'held off until',
    );
  });

  it('only lists relays belonging to this node', () => {
    const page = renderNodeDetail({
      devices: [
        device({ id: 'other', nodeId: 'elsewhere', name: 'Other Relay' }),
      ],
    });
    expect(page.textContent).not.toContain('Other Relay');
  });

  it('shows no relay card at all when the node has none', () => {
    expect(renderNodeDetail().querySelector('.relays')).toBeNull();
  });
});

describe('NodeDetail calibration', () => {
  function calibration(
    overrides: Partial<SensorCalibration> = {},
  ): SensorCalibration {
    return {
      nodeId: 'elantris',
      sensorId: 'scd4x-0',
      metric: 'temperature',
      offset: -0.3,
      method: CalibrationMethod.SameMedium,
      setAt: '2026-12-21T12:00:00.000Z',
      ...overrides,
    };
  }

  it("shows each of the sensor's offsets beside its reading, and links to calibrate it", async () => {
    const page = renderNodeDetail({
      calibrations: [
        calibration({ metric: 'co2', offset: 40 }),
        calibration(),
        calibration({ sensorId: 'other-probe', offset: 1 }),
      ],
    });
    await TestBed.inject(ApplicationRef).whenStable();

    const shown = page.querySelector('.calibration')?.textContent ?? '';
    expect(shown).toMatch(/Temperature offset\s+−0.30 °C \(same medium/);
    expect(shown).toMatch(/CO2 offset\s+\+40 PPM/);
    expect(shown).not.toContain('+1.00');
    expect(shown.indexOf('Temperature')).toBeLessThan(shown.indexOf('CO2'));
    expect(page.querySelector('.calibration a')?.getAttribute('href')).toBe(
      '/sensors',
    );
  });

  it('says a sensor has no offset', async () => {
    const page = renderNodeDetail();
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.querySelector('.calibration')?.textContent).toContain(
      'No calibration offset.',
    );
  });

  it('shows an offset confirmed elsewhere as soon as the socket says so', async () => {
    const page = renderNodeDetail();
    await TestBed.inject(ApplicationRef).whenStable();

    pushCalibrations(realtime, {
      calibrations: [calibration({ offset: 0.25 })],
      changes: [],
    });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.querySelector('.calibration')?.textContent).toContain(
      '+0.25 °C',
    );
  });
});
