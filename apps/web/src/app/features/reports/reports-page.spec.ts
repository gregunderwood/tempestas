import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  provideRouter,
  Router,
  type ActivatedRouteSnapshot,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushDevice,
  pushNode,
} from '../../testing/fake-realtime';
import {
  fakeReportsApi,
  type FakeReportsApi,
  type ReportAnswers,
} from '../../testing/render-report-tab';
import { device, node } from '../zones/zone-fixtures';
import { LAST_REPORT_KEY } from './last-report';
import {
  freezeMarginReport,
  heaterCycle,
  latestReading,
  nodeHealthReport,
  pumphouseFreezeMargin,
} from './report-fixtures';
import { REPORT_TABS } from './report-tabs';
import { REPORTS_ROUTES } from './reports.routes';

interface ReportsRouter {
  harness: RouterTestingHarness;
  reportsApi: FakeReportsApi;
  realtime: ReturnType<typeof createFakeRealtime>;
  visit(url: string): Promise<string>;
}

async function openReportsRouter(
  answers: ReportAnswers = {},
): Promise<ReportsRouter> {
  const reportsApi = fakeReportsApi(answers);
  const realtime = createFakeRealtime();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([{ path: 'reports', children: REPORTS_ROUTES }]),
      { provide: ApiService, useValue: reportsApi.api },
      { provide: RealtimeService, useValue: realtime },
    ],
  });
  const harness = await RouterTestingHarness.create();
  return {
    harness,
    reportsApi,
    realtime,
    visit: async (url) => {
      await harness.navigateByUrl(url);
      harness.detectChanges();
      return TestBed.inject(Router).url;
    },
  };
}

function readDeepestRoute(): ActivatedRouteSnapshot {
  let route = TestBed.inject(Router).routerState.snapshot.root;
  while (route.firstChild) {
    route = route.firstChild;
  }
  return route;
}

function tabLabels(page: HTMLElement): (string | undefined)[] {
  return Array.from(page.querySelectorAll('[mat-tab-link]')).map((link) =>
    link.textContent?.trim(),
  );
}

function selectedTabLabel(page: HTMLElement): string | undefined {
  return page
    .querySelector('[mat-tab-link][aria-selected="true"]')
    ?.textContent?.trim();
}

const SHOWN_REPORT_ELEMENTS: Record<string, string> = {
  runtime: 'temp-equipment-runtime-tab',
  'freeze-margin': 'temp-freeze-margin-tab',
  'time-in-range': 'temp-time-in-range-tab',
  'node-health': 'temp-node-health-tab',
  'co2-enrichment': 'temp-co2-enrichment-tab',
};

function loadEveryReportTab(): Promise<unknown> {
  return Promise.all(REPORT_TABS.map((tab) => tab.loadComponent()));
}

// Compiling the tabs takes seconds on a busy machine, and only a test's own time counts against its limit.
await loadEveryReportTab();

describe('ReportsPage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('offers a tab per report, in order', async () => {
    const reports = await openReportsRouter();
    await reports.visit('/reports/runtime');
    expect(tabLabels(reports.harness.fixture.nativeElement)).toEqual([
      'Runtime',
      'Freeze margin',
      'Time in range',
      'Agent health',
      'CO₂ enrichment',
    ]);
  });

  describe.each(REPORT_TABS.map((tab) => [tab.path, tab.label]))(
    '/reports/%s',
    (path, label) => {
      it('shows only that report, under its own tab', async () => {
        const reports = await openReportsRouter();
        expect(await reports.visit(`/reports/${path}`)).toBe(
          `/reports/${path}`,
        );
        const page: HTMLElement = reports.harness.fixture.nativeElement;
        expect(selectedTabLabel(page)).toBe(label);
        expect(page.querySelectorAll('temp-report-section')).toHaveLength(1);
        expect(page.querySelector(SHOWN_REPORT_ELEMENTS[path])).not.toBeNull();
      });

      it('names the report in the page title, under the Reports heading', async () => {
        const reports = await openReportsRouter();
        await reports.visit(`/reports/${path}`);
        expect(document.title).toBe(`${label} - Reports - tempestas`);
        expect(readDeepestRoute().data['heading']).toBe('Reports');
      });
    },
  );

  describe('opening /reports', () => {
    it('opens runtime the first time', async () => {
      const reports = await openReportsRouter();
      expect(await reports.visit('/reports')).toBe('/reports/runtime');
    });

    it('opens the report viewed last', async () => {
      const reports = await openReportsRouter();
      await reports.visit('/reports/node-health');
      expect(localStorage.getItem(LAST_REPORT_KEY)).toBe('node-health');
      expect(await reports.visit('/reports')).toBe('/reports/node-health');
    });

    it('opens runtime when the remembered report is no longer one', async () => {
      localStorage.setItem(LAST_REPORT_KEY, 'readings');
      const reports = await openReportsRouter();
      expect(await reports.visit('/reports')).toBe('/reports/runtime');
    });

    it('opens runtime when browser storage is blocked', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
      const reports = await openReportsRouter();
      expect(await reports.visit('/reports')).toBe('/reports/runtime');
      expect(await reports.visit('/reports/freeze-margin')).toBe(
        '/reports/freeze-margin',
      );
    });
  });

  describe('a hidden report', () => {
    it('is never fetched', async () => {
      const reports = await openReportsRouter();
      await reports.visit('/reports/runtime');
      expect(reports.reportsApi.requestCount('fetchEquipmentRuntime')).toBe(1);
      expect(reports.reportsApi.requestCount('fetchFreezeMargin')).toBe(0);
      expect(reports.reportsApi.requestCount('fetchTimeInRange')).toBe(0);
      expect(reports.reportsApi.requestCount('fetchNodeHealth')).toBe(0);
      expect(reports.reportsApi.requestCount('fetchCo2Enrichment')).toBe(0);
    });

    it('stops fetching once its tab is left, and fetches fresh on coming back', async () => {
      const reports = await openReportsRouter({
        fetchFreezeMargin: [
          of(freezeMarginReport([pumphouseFreezeMargin()])),
          of(freezeMarginReport([pumphouseFreezeMargin()])),
        ],
      });
      await reports.visit('/reports/freeze-margin');
      expect(reports.reportsApi.requestCount('fetchFreezeMargin')).toBe(1);

      await reports.visit('/reports/time-in-range');
      pushDevice(reports.realtime, device());
      reports.realtime.readings.set({
        patji: { ...latestReading('patji'), createdAt: '2026-09-09T20:00:00Z' },
      });
      TestBed.tick();
      expect(reports.reportsApi.requestCount('fetchFreezeMargin')).toBe(1);

      reports.realtime.readings.set({});
      await reports.visit('/reports/freeze-margin');
      expect(reports.reportsApi.requestCount('fetchFreezeMargin')).toBe(2);
    });

    it('ignores node pushes and rules cycles once node health is left', async () => {
      const reports = await openReportsRouter({
        fetchNodeHealth: [of(nodeHealthReport())],
      });
      await reports.visit('/reports/node-health');
      expect(reports.reportsApi.requestCount('fetchNodeHealth')).toBe(1);

      await reports.visit('/reports/runtime');
      pushNode(reports.realtime, { ...node('patji', null), online: false });
      reports.realtime.latestRulesCycle.set(heaterCycle('sensor-stale'));
      TestBed.tick();
      expect(reports.reportsApi.requestCount('fetchNodeHealth')).toBe(1);
    });
  });
});
