import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MatDialog, type MatDialogConfig } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import {
  DeviceRole,
  type Device,
  type RulesCycle,
  type SystemStatus,
  type Zone,
  type ZoneRuleChange,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { describeFollowing } from '../../shared/leadership';
import {
  createFakeRealtime,
  pushDevice,
  pushNode,
  pushZone,
  type FakeRealtime,
} from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import { ZonesPage } from './zones-page';
import type { ApplyTemplateDialogData } from './apply-template-dialog';
import {
  NOW,
  PUMPHOUSE,
  PUMPHOUSE_REFUSED,
  cycleOf,
  device,
  heatTape,
  node,
  probe,
  pumphouseEvaluation,
  pumphouseHistory,
} from './zone-fixtures';

interface RenderedPage {
  page: HTMLElement;
  realtime: FakeRealtime;
  openDialog: ReturnType<typeof vi.fn>;
  fetchZoneRuleChanges: ReturnType<typeof vi.fn>;
  render(): void;
  countHistoryFetches(): number;
}

interface RenderOptions {
  zones?: Zone[];
  firstCycle?: RulesCycle | null;
  failingRequests?: ApiRequest[];
  pendingRequests?: ApiRequest[];
  browserClockAheadSeconds?: number;
  ruleChanges?: ZoneRuleChange[];
  devices?: Device[];
}

type ApiRequest =
  | 'fetchZones'
  | 'fetchNodes'
  | 'fetchDevices'
  | 'fetchLatestReadings'
  | 'fetchLatestRulesCycle'
  | 'fetchZoneHistory';

function respondTo<Body>(
  request: ApiRequest,
  options: RenderOptions,
  body: Body,
): Observable<Body> {
  if (options.failingRequests?.includes(request)) {
    return throwError(() => new Error('offline'));
  }
  if (options.pendingRequests?.includes(request)) return NEVER;
  return of(body);
}

function renderZonesPage(options: RenderOptions = {}): RenderedPage {
  const browserClockAheadMilliseconds =
    (options.browserClockAheadSeconds ?? 0) * 1_000;
  vi.setSystemTime(NOW.getTime() + browserClockAheadMilliseconds);
  const realtime = createFakeRealtime();
  let historyFetches = 0;
  const openDialog = vi.fn(() => ({ afterClosed: () => of(undefined) }));
  const fetchZoneRuleChanges = vi.fn(() => of(options.ruleChanges ?? []));
  realtime.serverClockOffsetMilliseconds.set(-browserClockAheadMilliseconds);
  const firstCycle =
    options.firstCycle === undefined
      ? cycleOf([pumphouseEvaluation()])
      : options.firstCycle;
  TestBed.configureTestingModule({
    imports: [ZonesPage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ApiService,
        useValue: {
          fetchZones: () =>
            respondTo('fetchZones', options, options.zones ?? [PUMPHOUSE]),
          fetchNodes: () =>
            respondTo('fetchNodes', options, [node('patji', 'z-pump')]),
          fetchLatestRulesCycle: () =>
            respondTo('fetchLatestRulesCycle', options, firstCycle),
          fetchLatestReadings: () =>
            respondTo('fetchLatestReadings', options, [
              probe('pipes', 17.5),
              probe('air', 19.4),
            ]),
          fetchDevices: () =>
            respondTo(
              'fetchDevices',
              options,
              options.devices ?? [device(), heatTape()],
            ),
          fetchZoneRuleChanges,
          fetchZoneHistory: () => {
            historyFetches += 1;
            return respondTo('fetchZoneHistory', options, pumphouseHistory());
          },
        },
      },
      { provide: RealtimeService, useValue: realtime },
      { provide: MatDialog, useValue: { open: openDialog } },
    ],
  });
  const fixture = TestBed.createComponent(ZonesPage);
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  render();
  return {
    page: fixture.nativeElement as HTMLElement,
    realtime,
    openDialog,
    fetchZoneRuleChanges,
    render,
    countHistoryFetches: () => historyFetches,
  };
}

function probeLabelsOf(page: HTMLElement): string[] {
  return [...page.querySelectorAll('.probe__name')].map(
    (label) => label.textContent?.trim() ?? '',
  );
}

function statusWhile(isLeading: boolean): SystemStatus {
  return {
    at: NOW.toISOString(),
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors: [],
    staleControls: [],
    stuckOnControls: [],
    nodesOnline: 1,
    nodesTotal: 1,
    nodesPending: 0,
    isLeading,
    lastEvaluationAt: null,
    release: null,
    sentAt: NOW.toISOString(),
  };
}

function zoneSubtitleText(page: HTMLElement): string {
  return (
    page.querySelector('.zone mat-card-subtitle')?.textContent ?? ''
  ).replace(/\s+/g, ' ');
}

function countFollowerNotices(page: HTMLElement): number {
  return (page.textContent ?? '').split(FOLLOWER_NOTICE).length - 1;
}

const FOLLOWER_NOTICE = describeFollowing('the leader');

const FROST_PROTECTION_APPLIED: ZoneRuleChange = {
  id: 'change-1',
  zoneId: 'z-pump',
  template: 'frost-protection',
  templateName: 'Frost protection',
  rulesConfigBefore: {},
  rulesConfigAfter: PUMPHOUSE.rulesConfig,
  changedFrom: '192.168.10.20',
  changedAt: '2026-12-27T20:15:00.000Z',
};

const SEED_ROOM: Zone = {
  id: 'z-seed',
  slug: 'seed-room',
  displayName: 'Seed room',
  updatedAt: '2026-11-20T21:00:00.000Z',
  rulesConfig: {
    enabledRoles: [],
    sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
    rules: {},
    timezone: 'America/Vancouver',
  },
};

function zoneNamesOf(page: HTMLElement): string[] {
  return [...page.querySelectorAll('.zone__name')].map(
    (name) => name.textContent?.trim() ?? '',
  );
}

function alertText(page: HTMLElement): string | undefined {
  return page.querySelector('[role="alert"]')?.textContent ?? undefined;
}

describe('ZonesPage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('renders a zone with its rules, probes and devices from first paint', () => {
    const { page } = renderZonesPage();
    expect(page.textContent).toContain('Pumphouse');
    expect(page.textContent).toContain('Controls on the coldest probe');
    expect(page.textContent).toContain('OFF · above setpoint');
    expect(page.querySelectorAll('.bar__track')).toHaveLength(2);
    expect(page.querySelector('.probe--controlling')?.textContent).toContain(
      'pipes',
    );
    expect(page.textContent).toContain(
      'Rules change only by applying a reviewed template.',
    );
  });

  it('offers to apply a template to each zone, opening it on that zone', () => {
    const { page, openDialog, render } = renderZonesPage();

    findButton(page, 'Apply a template').click();
    render();

    const [, options] = openDialog.mock.calls[0] as unknown as [
      unknown,
      MatDialogConfig<ApplyTemplateDialogData>,
    ];
    expect(options.data?.zone).toBe(PUMPHOUSE);
    expect(
      options.data
        ?.relaysByRole()
        .get(DeviceRole.HeatTape)
        ?.map((relay) => relay.name),
    ).toEqual(['Heat tape']);
  });

  it('gives the dialog no relays to read for a zone whose card cannot be drawn, so it cannot say a role has none', () => {
    const undrawablePumphouse = {
      ...PUMPHOUSE,
      rulesConfig: null,
    } as unknown as Zone;
    const { page, openDialog, render } = renderZonesPage({
      zones: [undrawablePumphouse],
    });

    findButton(page, 'Apply a template').click();
    render();

    const [, options] = openDialog.mock.calls[0] as unknown as [
      unknown,
      MatDialogConfig<ApplyTemplateDialogData>,
    ];
    expect(options.data?.relaysByRole().has(DeviceRole.HeatTape)).toBe(false);
  });

  it('offers no template on a follower and says rules are changed on the leader', () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.status.set(statusWhile(false));
    render();

    expect(page.textContent).not.toContain('Apply a template');
    expect(page.textContent).toContain(
      'Rules are changed on the leader, by applying a reviewed template.',
    );
  });

  it('names the last template applied, where from and when', () => {
    const { page } = renderZonesPage({
      ruleChanges: [FROST_PROTECTION_APPLIED],
    });

    expect(
      page.querySelector('[aria-label="Rule changes"]')?.textContent,
    ).toContain('Frost protection applied from 192.168.10.20');
  });

  it('names a burner still on with no rule until it is off', () => {
    const burner = device({
      id: 'd-burner',
      name: 'CO2 burner',
      role: DeviceRole.Co2Generator,
      isOn: true,
    });
    const findUnruled = (): string | undefined =>
      page
        .querySelector('[aria-label="Devices with no rule"]')
        ?.textContent?.replace(/\s+/g, ' ');
    const { page, realtime, render } = renderZonesPage({ devices: [burner] });
    vi.advanceTimersByTime(1);
    expect(findUnruled()).toContain('CO2 burner: ON');

    pushDevice(realtime, { ...burner, isOn: false });
    render();
    expect(findUnruled()).toBeUndefined();
  });

  it("sends a follower's reader to the leader to switch a device with no rule", () => {
    const burner = device({
      id: 'd-burner',
      name: 'CO2 burner',
      role: DeviceRole.Co2Generator,
      isOn: true,
    });
    const { page, realtime, render } = renderZonesPage({ devices: [burner] });
    vi.advanceTimersByTime(1);
    realtime.status.set(statusWhile(false));
    render();

    const unruled = page.querySelector('[aria-label="Devices with no rule"]');
    expect(unruled?.textContent).toContain(
      "Switch one on the leader's Devices page.",
    );
    expect(unruled?.querySelector('a')).toBeNull();
  });

  it('reads the rule changes again when a push moves the zone on', () => {
    const { realtime, render, fetchZoneRuleChanges } = renderZonesPage();
    vi.advanceTimersByTime(1);
    expect(fetchZoneRuleChanges).toHaveBeenCalledTimes(1);

    pushZone(realtime, { ...PUMPHOUSE, updatedAt: '2026-12-27T20:15:00.000Z' });
    render();

    expect(fetchZoneRuleChanges).toHaveBeenCalledTimes(2);
    expect(fetchZoneRuleChanges).toHaveBeenLastCalledWith('z-pump', {
      isBackground: true,
    });
  });

  it('shows a zone created in another browser without a reload', () => {
    const { page, realtime, render } = renderZonesPage();
    vi.advanceTimersByTime(1);

    pushZone(realtime, SEED_ROOM);
    render();

    expect(zoneNamesOf(page)).toEqual(['Pumphouse', 'Seed room']);
  });

  it('says a zone with every rule off drives nothing', () => {
    const { page } = renderZonesPage({ zones: [SEED_ROOM] });

    expect(page.textContent).toContain(
      'Every rule is off, so this zone drives nothing.',
    );
  });

  it('opens the New zone form on the leader', () => {
    const { page, openDialog, render } = renderZonesPage();

    findButton(page, 'New zone').click();
    render();

    expect(openDialog).toHaveBeenCalledOnce();
  });

  it('offers no New zone on a follower, which writes no zones', () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.status.set(statusWhile(false));
    render();

    expect(page.textContent).not.toContain('New zone');
  });

  it('follows each rules cycle pushed over the socket', () => {
    const { page, realtime, render } = renderZonesPage();
    const coldEvaluation = pumphouseEvaluation();
    coldEvaluation.decisions[0] = {
      ...coldEvaluation.decisions[0],
      desired: 'on',
      reason: 'temp-below-setpoint',
    };
    realtime.latestRulesCycle.set(cycleOf([coldEvaluation]));
    render();
    expect(page.textContent).toContain('ON · below setpoint');
  });

  it('puts a zone the rules engine refused on its card', () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.latestRulesCycle.set(PUMPHOUSE_REFUSED);
    render();
    expect(alertText(page)).toContain('invalid rules_config');
  });

  it('keeps every pushed device state, not only the newest', () => {
    const { page, realtime, render } = renderZonesPage();
    vi.advanceTimersByTime(1);
    pushDevice(realtime, device({ isOn: true }));
    render();
    pushDevice(realtime, heatTape({ isOn: true }));
    render();
    expect(page.querySelectorAll('.device--on')).toHaveLength(2);
  });

  it('shows a failing zone from first paint, before any socket message', () => {
    const { page } = renderZonesPage({ firstCycle: PUMPHOUSE_REFUSED });
    expect(alertText(page)).toContain('invalid rules_config');
    expect(page.textContent).not.toContain('OFF · above setpoint');
  });

  it('keeps rendering the other zones when one config cannot be drawn', () => {
    const brokenZone = {
      ...PUMPHOUSE,
      id: 'z-broken',
      slug: 'broken',
      displayName: 'Broken',
      rulesConfig: null,
    } as unknown as Zone;
    const { page } = renderZonesPage({ zones: [brokenZone, PUMPHOUSE] });
    expect(page.textContent).toContain('Broken');
    expect(page.textContent).toContain("this zone's config cannot be drawn");
    expect(page.textContent).toContain('OFF · above setpoint');
  });

  it('keeps drawing the other zones when a config is missing its roles', () => {
    const brokenZone = {
      ...PUMPHOUSE,
      id: 'z-broken',
      slug: 'broken',
      displayName: 'Broken',
      rulesConfig: {},
    } as unknown as Zone;
    const { page } = renderZonesPage({ zones: [brokenZone, PUMPHOUSE] });
    expect(page.textContent).toContain('Broken');
    expect(page.textContent).toContain('Low 2.9 °C');
  });

  it('says the rules have stopped once a minute passes with no new cycle', () => {
    const { page, render } = renderZonesPage();
    expect(alertText(page)).toBeUndefined();
    vi.advanceTimersByTime(61_000);
    render();
    expect(alertText(page)).toContain('Rules have not run for over a minute.');
  });

  it('does not say the rules have stopped when the browser clock runs ahead of the server', () => {
    const { page } = renderZonesPage({ browserClockAheadSeconds: 300 });
    expect(alertText(page)).toBeUndefined();
    expect(page.textContent).toContain('rules ran 3 s ago');
  });

  it('still says the rules have stopped when the browser clock runs behind the server', () => {
    const { page, render } = renderZonesPage({
      browserClockAheadSeconds: -300,
    });
    expect(page.textContent).toContain('rules ran 3 s ago');
    vi.advanceTimersByTime(61_000);
    render();
    expect(alertText(page)).toContain('Rules have not run for over a minute.');
  });

  it('says a follower is following rather than that the rules have stopped', () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.status.set(statusWhile(false));
    vi.advanceTimersByTime(61_000);
    render();
    expect(page.textContent).toContain(FOLLOWER_NOTICE);
    expect(alertText(page)).toBeUndefined();
  });

  it('says a follower is following from first paint, with no cycle to show', () => {
    const { page, realtime, render } = renderZonesPage({ firstCycle: null });
    realtime.status.set(statusWhile(false));
    render();
    expect(page.textContent).toContain(FOLLOWER_NOTICE);
    expect(alertText(page)).toBeUndefined();
  });

  it('keeps the stall alert on the leader and drops the follower notice once promoted', () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.status.set(statusWhile(false));
    render();
    realtime.status.set(statusWhile(true));
    vi.advanceTimersByTime(61_000);
    render();
    expect(page.textContent).not.toContain(FOLLOWER_NOTICE);
    expect(alertText(page)).toContain('Rules have not run for over a minute.');
  });

  it("leaves the follower notice off a follower's zone card", () => {
    const { page, realtime, render } = renderZonesPage({ firstCycle: null });
    realtime.status.set(statusWhile(false));
    render();
    expect(zoneSubtitleText(page)).not.toContain(FOLLOWER_NOTICE);
    expect(zoneSubtitleText(page)).not.toContain('rules have not run yet');
    expect(zoneSubtitleText(page)).not.toContain('·');
  });

  it('says a follower is following exactly once, however many zones it shows', () => {
    const { page, realtime, render } = renderZonesPage({
      zones: [
        PUMPHOUSE,
        { ...PUMPHOUSE, id: 'z-cellar', slug: 'cellar', displayName: 'Cellar' },
      ],
    });
    realtime.status.set(statusWhile(false));
    render();
    expect(page.querySelectorAll('.zone')).toHaveLength(2);
    expect(countFollowerNotices(page)).toBe(1);
  });

  it("keeps how long ago the rules ran on the leader's zone card", () => {
    const { page, realtime, render } = renderZonesPage();
    realtime.status.set(statusWhile(true));
    render();
    expect(zoneSubtitleText(page)).toContain('· rules ran 3 s ago');
    expect(countFollowerNotices(page)).toBe(0);
  });

  it("says on the leader's zone card that rules have not run yet before the first cycle", () => {
    const { page, realtime, render } = renderZonesPage({ firstCycle: null });
    realtime.status.set(statusWhile(true));
    render();
    expect(zoneSubtitleText(page)).toContain('rules have not run yet');
    expect(zoneSubtitleText(page)).not.toContain(FOLLOWER_NOTICE);
  });

  it('ages the subtitle with the clock', () => {
    const { page, render } = renderZonesPage();
    expect(page.textContent).toContain('rules ran 3 s ago');
    vi.advanceTimersByTime(5_000);
    render();
    expect(page.textContent).toContain('rules ran 8 s ago');
  });

  it('says it could not load the zones rather than that there are none', () => {
    const { page } = renderZonesPage({ failingRequests: ['fetchZones'] });
    expect(page.textContent).toContain('Could not load the zones.');
    expect(page.textContent).not.toContain('No zones yet');
  });

  it('says which source failed rather than that a zone has no probes', () => {
    const { page } = renderZonesPage({ failingRequests: ['fetchNodes'] });
    expect(page.textContent).toContain('Could not load the agents.');
    expect(page.textContent).not.toContain('No probes reporting');
  });

  it('waits for every source rather than saying a role has no device', () => {
    const { page } = renderZonesPage({ pendingRequests: ['fetchDevices'] });
    expect(page.textContent).toContain('Loading zones…');
    expect(page.textContent).not.toContain('No device has this role');
  });

  it('names every source that failed together', () => {
    const { page } = renderZonesPage({
      failingRequests: [
        'fetchNodes',
        'fetchLatestReadings',
        'fetchLatestRulesCycle',
      ],
    });
    expect(page.textContent).toContain(
      'Could not load the agents, readings, rules cycle.',
    );
  });

  it('draws from a rules cycle pushed over the socket while its request hangs', () => {
    const { page, realtime, render } = renderZonesPage({
      pendingRequests: ['fetchLatestRulesCycle'],
    });
    expect(page.textContent).toContain('Loading zones…');
    realtime.latestRulesCycle.set(cycleOf([pumphouseEvaluation()]));
    render();
    expect(page.textContent).toContain('OFF · above setpoint');
    expect(probeLabelsOf(page)).toEqual(['air', 'pipes']);
  });

  it('waits for the readings request even when some readings were pushed', () => {
    const { page, realtime, render } = renderZonesPage({
      pendingRequests: ['fetchLatestReadings'],
    });
    realtime.readings.set({ 'patji/pipes': probe('pipes', 17.5) });
    render();
    expect(page.textContent).toContain('Loading zones…');
    expect(page.textContent).not.toContain('No probes reporting');
  });

  it('does not call a pushed rules cycle out of date when its request failed', () => {
    const { page, realtime, render } = renderZonesPage({
      failingRequests: ['fetchLatestRulesCycle'],
    });
    realtime.latestRulesCycle.set(cycleOf([pumphouseEvaluation()]));
    render();
    expect(page.textContent).not.toContain('rules cycle');
    expect(page.textContent).toContain('OFF · above setpoint');
  });

  it('dims a stale reading that is off the scale', () => {
    const { page } = renderZonesPage({
      firstCycle: cycleOf([
        pumphouseEvaluation({ staleRoles: [DeviceRole.HeatTape] }),
      ]),
    });
    expect(page.querySelectorAll('.bar__offscale--stale')).toHaveLength(1);
  });

  it('recovers from a failed request when the socket reconnects', () => {
    const options: RenderOptions = { failingRequests: ['fetchDevices'] };
    const { page, realtime, render } = renderZonesPage(options);
    expect(page.textContent).toContain('Could not load the devices.');
    options.failingRequests = [];
    realtime.reconnectCount.update((count) => count + 1);
    render();
    expect(page.textContent).not.toContain('Could not load');
    expect(page.querySelectorAll('.device')).toHaveLength(2);
  });

  it('keeps showing devices but says so when refreshing them fails', () => {
    const options: RenderOptions = {};
    const { page, realtime, render } = renderZonesPage(options);
    options.failingRequests = ['fetchDevices'];
    realtime.reconnectCount.update((count) => count + 1);
    render();
    expect(page.textContent).toContain(
      'Could not refresh the devices; what follows may be out of date.',
    );
    expect(page.querySelectorAll('.device')).toHaveLength(2);
  });

  it('names each zone in a heading above its rules', () => {
    const { page } = renderZonesPage();
    expect(page.querySelector('h2')?.textContent).toContain('Pumphouse');
    expect(
      [...page.querySelectorAll('h3')].map((heading) => heading.textContent),
    ).toEqual(['Last 24 hours', 'Heater', 'Heat tape']);
  });

  it('shows the last 24 hours on the zone card, with unknown drawn apart from off', () => {
    const { page } = renderZonesPage();
    const history = page.querySelector('.zone .history');
    expect(history?.querySelectorAll('.plot__line')).toHaveLength(1);
    expect(history?.querySelector('.run__name')?.textContent).toContain(
      'Heater',
    );
    expect(history?.querySelector('.run__summary')?.textContent).toContain(
      'on 2 h 0 min · 0 starts · unknown 4 h 0 min',
    );
    expect(
      history?.querySelectorAll('.run__strip .run__segment--unknown'),
    ).toHaveLength(1);
    expect(
      history?.querySelectorAll('.run__strip .run__segment--off'),
    ).toHaveLength(1);
  });

  it('keeps the rest of the card when the history cannot be loaded', () => {
    const { page } = renderZonesPage({ failingRequests: ['fetchZoneHistory'] });
    expect(page.textContent).toContain('Could not load the last 24 hours.');
    expect(page.querySelectorAll('.device')).toHaveLength(2);
    expect(page.textContent).not.toContain('Could not load the devices');
  });

  it('fetches the history again when a device switches or a node changes, not on a clock', () => {
    const { realtime, render, countHistoryFetches } = renderZonesPage();
    expect(countHistoryFetches()).toBe(1);
    vi.advanceTimersByTime(10 * 60_000);
    render();
    expect(countHistoryFetches()).toBe(1);
    pushDevice(realtime, device({ isOn: true, onAt: NOW.toISOString() }));
    render();
    expect(countHistoryFetches()).toBe(2);
    pushNode(realtime, node('patji', 'z-pump'));
    render();
    expect(countHistoryFetches()).toBe(3);
  });

  it('draws a pushed switch on the strip even when the refetch has not caught up', () => {
    const { page, realtime, render } = renderZonesPage();
    vi.advanceTimersByTime(60_000);
    pushDevice(
      realtime,
      device({ isOn: true, onAt: new Date(Date.now() - 1_000).toISOString() }),
    );
    render();
    expect(page.querySelectorAll('.run__strip .run__segment--on')).toHaveLength(
      2,
    );
  });
});
