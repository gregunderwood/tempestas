import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type Route } from '@angular/router';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { of } from 'rxjs';
import { App } from './app';
import { ApiService } from './core/api.service';
import { HubContextService } from './core/hub-context.service';
import { RealtimeService } from './core/realtime.service';
import { PageHeading } from './core/page-heading';
import { createFakeRealtime } from './testing/fake-realtime';
import {
  ArrangeMode,
  CardArrangement,
} from './shared/arrange/card-arrangement';
import type {
  EnvironmentName,
  HubSiteContext,
  SystemStatus,
} from '@tempestas/domain';

function statusOf(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    at: '2026-01-10T12:00:00.000Z',
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors: [],
    staleControls: [],
    stuckOnControls: [],
    noProgressControls: [],
    nodesOnline: 2,
    nodesTotal: 2,
    nodesPending: 0,
    isLeading: true,
    lastEvaluationAt: '2026-01-10T12:00:00.000Z',
    release: null,
    sentAt: '2026-01-10T12:00:00.000Z',
    ...overrides,
  };
}

const ROUTES: Route[] = [
  {
    path: 'reports',
    data: { heading: 'Reports', subtitle: 'How the nights went' },
    children: [],
  },
  { path: 'zones', children: [] },
];

function renderShell(
  status: SystemStatus | null,
  isConnected = true,
  environmentName: EnvironmentName | null = 'production',
  isReplay = false,
  hubContext: HubSiteContext | null = null,
) {
  const statusSignal = signal(status);
  const realtime = {
    ...createFakeRealtime({
      connected: signal(isConnected),
      status: statusSignal,
      environmentName: signal(environmentName),
      isReplay: signal(isReplay),
    }),
    connect: () => undefined,
  };
  TestBed.configureTestingModule({
    imports: [App],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter(ROUTES),
      { provide: RealtimeService, useValue: realtime },
      { provide: ApiService, useValue: { fetchDevices: () => of([]) } },
      {
        provide: HubContextService,
        useValue: {
          context: signal(hubContext).asReadonly(),
          load: async () => undefined,
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(App);
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    element,
    statusSignal,
    menuButton: element.querySelector<HTMLButtonElement>('.temp-menu-button'),
    nav: element.querySelector<HTMLElement>('#temp-nav'),
    banner: () => element.querySelector<HTMLElement>('.banner'),
    alert: () => element.querySelector<HTMLElement>('[role="alert"]'),
    environmentBanner: () =>
      element.querySelector<HTMLElement>('.temp-virtual-environment-banner'),
    replayNotice: () =>
      element.querySelector<HTMLElement>('.temp-replay-notice'),
  };
}

async function navigateTo(fixture: { detectChanges(): void }, url: string) {
  await TestBed.inject(Router).navigateByUrl(url);
  fixture.detectChanges();
}

describe('App shell', () => {
  it('links every screen from the nav', () => {
    const { nav } = renderShell(statusOf());
    const labels = Array.from(nav?.querySelectorAll('a') ?? []).map((link) =>
      link.textContent?.trim(),
    );
    expect(labels).toEqual([
      'Dashboard',
      'Reports',
      'Zones',
      'Devices',
      'Sensors',
      'Nodes',
      'System',
    ]);
  });

  it('marks the current screen for a screen reader', async () => {
    const { fixture, nav } = renderShell(statusOf());
    await navigateTo(fixture, '/reports');
    const current = nav?.querySelector('[aria-current="page"]');
    expect(current?.textContent).toContain('Reports');
  });

  it('titles the top bar from the route', async () => {
    const { fixture, element } = renderShell(statusOf());
    await navigateTo(fixture, '/reports');
    expect(element.querySelector('.temp-heading')?.textContent).toBe('Reports');
    expect(element.querySelector('.temp-subtitle')?.textContent).toBe(
      'How the nights went',
    );
  });

  it('lets a page name itself, until the next navigation', async () => {
    const { fixture, element } = renderShell(statusOf());
    await navigateTo(fixture, '/reports');
    TestBed.inject(PageHeading).showPage({
      heading: 'greenhouse',
      subtitle: 'linux node',
    });
    fixture.detectChanges();
    expect(element.querySelector('.temp-heading')?.textContent).toBe(
      'greenhouse',
    );

    await navigateTo(fixture, '/zones');
    expect(element.querySelector('.temp-heading')?.textContent).toBe(
      'tempestas',
    );
  });

  it('keeps a page name through a navigation that stays on the page', async () => {
    const { fixture, element } = renderShell(statusOf());
    await navigateTo(fixture, '/reports');
    TestBed.inject(PageHeading).showPage({
      heading: 'greenhouse',
      subtitle: 'linux node',
    });
    await navigateTo(fixture, '/reports?days=7');
    expect(element.querySelector('.temp-heading')?.textContent).toBe(
      'greenhouse',
    );
  });

  it('says so when the socket is down', () => {
    const { element } = renderShell(statusOf(), false);
    expect(element.textContent).toContain('offline');
  });
});

// Holding last state is only sound if this alarm is visible, so its absence is a safety defect.
describe('App shell stale-sensor banner', () => {
  const pumphouseOut = statusOf({
    at: '2026-01-10T12:14:00.000Z',
    sensorStale: true,
    staleRoles: ['heater'] as never,
    rolesWithNoSensor: [],
    quietSensors: [
      {
        nodeId: 'patji',
        sensorId: 'pipes',
        lastReadingAt: '2026-01-10T12:00:00.000Z',
      },
    ],
    staleControls: [
      {
        zoneSlug: 'pumphouse',
        zoneName: 'Pumphouse',
        role: 'heater' as never,
        cause: 'sensors-quiet',
        desired: 'on',
        devices: [
          { deviceId: 'heater-1', deviceName: 'Heater', outcome: 'applied' },
        ],
      },
    ],
  });

  beforeEach(() => localStorage.clear());

  function hideButton(banner: HTMLElement | null) {
    return banner?.querySelector<HTMLButtonElement>('button') ?? null;
  }

  it('names each quiet sensor and what each affected device is doing', () => {
    const text = renderShell(pumphouseOut).banner()?.textContent ?? '';
    expect(text).toContain('1 sensor quiet · Pumphouse: Heater turned ON');
    expect(text).toContain('patji/pipes');
    expect(text).toContain('14 min');
  });

  // A screen reader rereads a live region on every change, so a ticking minute count must stay out of it.
  it('keeps the minute count out of the part a screen reader announces', () => {
    const alert = renderShell(pumphouseOut).alert();
    expect(alert?.textContent).toContain('1 sensor quiet');
    expect(alert?.textContent).not.toContain('min)');
  });

  it('links each quiet sensor to its node', () => {
    const link = renderShell(pumphouseOut).banner()?.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/nodes/patji');
  });

  it('is raised for a quiet sensor even while the rules have others to go on', () => {
    const oneProbeOut = statusOf({
      quietSensors: pumphouseOut.quietSensors,
    });
    const text = renderShell(oneProbeOut).banner()?.textContent ?? '';
    expect(text).toContain('patji/pipes');
    expect(text).toContain('other sensors to go on');
  });

  it('is absent when nothing is quiet', () => {
    expect(renderShell(statusOf()).banner()).toBeNull();
  });

  it('is absent before the first status has arrived', () => {
    expect(renderShell(null).banner()).toBeNull();
  });

  it('sits full width above the page, never inside the nav the narrow layout hides', () => {
    const { element, nav, banner } = renderShell(pumphouseOut);
    const host = banner()?.closest('temp-quiet-sensor-banner');
    expect(host?.parentElement).toBe(element.querySelector('.temp-content'));
    expect(nav?.contains(banner())).toBe(false);
    expect(host?.nextElementSibling?.tagName).toBe('MAIN');
  });

  it('stays in place while the narrow layout has its menu open', () => {
    const { fixture, menuButton, nav, banner } = renderShell(pumphouseOut);
    menuButton?.click();
    fixture.detectChanges();
    expect(nav?.classList.contains('temp-rail-open')).toBe(true);
    const host = banner()?.closest('temp-quiet-sensor-banner');
    expect(host?.parentElement?.classList).toContain('temp-content');
    expect(host?.nextElementSibling?.tagName).toBe('MAIN');
  });

  it('hides down to one line that is still on the page', () => {
    const { fixture, banner } = renderShell(pumphouseOut);
    hideButton(banner())?.click();
    fixture.detectChanges();

    expect(banner()?.textContent).toContain(
      '1 sensor quiet · Pumphouse: Heater turned ON',
    );
    expect(banner()?.querySelector('ul')?.closest('[hidden]')).not.toBeNull();
    expect(hideButton(banner())?.textContent?.trim()).toBe('Show');
  });

  it('opens again when another sensor goes quiet', () => {
    const { fixture, banner, statusSignal } = renderShell(pumphouseOut);
    hideButton(banner())?.click();
    fixture.detectChanges();

    statusSignal.set({
      ...pumphouseOut,
      quietSensors: [
        ...pumphouseOut.quietSensors,
        {
          nodeId: 'patji',
          sensorId: 'air-1',
          lastReadingAt: '2026-01-10T12:10:00.000Z',
        },
      ],
    });
    fixture.detectChanges();

    expect(banner()?.querySelector('ul')?.textContent).toContain('patji/air-1');
  });

  it('stays hidden across a reload while the news is the same', () => {
    const first = renderShell(pumphouseOut);
    hideButton(first.banner())?.click();
    TestBed.resetTestingModule();

    const { banner } = renderShell({
      ...pumphouseOut,
      at: '2026-01-10T12:20:00.000Z',
    });
    expect(hideButton(banner())?.textContent?.trim()).toBe('Show');
  });

  it('opens already open when the same sensor fails again after recovering', () => {
    const { fixture, banner, statusSignal } = renderShell(pumphouseOut);
    hideButton(banner())?.click();
    fixture.detectChanges();

    statusSignal.set(statusOf());
    fixture.detectChanges();
    statusSignal.set({
      ...pumphouseOut,
      quietSensors: [
        {
          ...pumphouseOut.quietSensors[0],
          lastReadingAt: '2026-01-10T13:00:00.000Z',
        },
      ],
    });
    fixture.detectChanges();

    expect(hideButton(banner())?.textContent?.trim()).toBe('Hide');
  });

  it('keeps focus on its one toggle, and says whether it is open', () => {
    const { fixture, banner } = renderShell(pumphouseOut);
    const toggle = hideButton(banner());
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    toggle?.click();
    fixture.detectChanges();
    expect(hideButton(banner())).toBe(toggle);
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    const controlled = banner()?.querySelector(
      `#${toggle?.getAttribute('aria-controls')}`,
    );
    expect(controlled).not.toBeNull();
  });

  it('opens again on Show', () => {
    const { fixture, banner } = renderShell(pumphouseOut);
    hideButton(banner())?.click();
    fixture.detectChanges();
    hideButton(banner())?.click();
    fixture.detectChanges();
    expect(banner()?.querySelector('ul')?.closest('[hidden]')).toBeNull();
  });
});

// Below 64rem the nav is a drawer; a closed one must leave the tab order and not survive a navigation.
describe('App shell menu', () => {
  it('starts closed and says so to a screen reader', () => {
    const { menuButton, nav } = renderShell(statusOf());
    expect(menuButton?.getAttribute('aria-expanded')).toBe('false');
    expect(nav?.classList.contains('temp-rail-open')).toBe(false);
  });

  it('opens and closes on the button', () => {
    const { fixture, menuButton, nav } = renderShell(statusOf());
    menuButton?.click();
    fixture.detectChanges();
    expect(menuButton?.getAttribute('aria-expanded')).toBe('true');
    expect(nav?.classList.contains('temp-rail-open')).toBe(true);

    menuButton?.click();
    fixture.detectChanges();
    expect(menuButton?.getAttribute('aria-expanded')).toBe('false');
    expect(nav?.classList.contains('temp-rail-open')).toBe(false);
  });

  it('points the button at the nav it controls', () => {
    const { menuButton, nav } = renderShell(statusOf());
    expect(menuButton?.getAttribute('aria-controls')).toBe(nav?.id);
  });

  it('closes on Escape', () => {
    const { fixture, menuButton, nav } = renderShell(statusOf());
    menuButton?.click();
    fixture.detectChanges();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(nav?.classList.contains('temp-rail-open')).toBe(false);
  });

  it('hands focus back to the menu button on Escape', () => {
    const { fixture, menuButton, nav } = renderShell(statusOf());
    menuButton?.click();
    fixture.detectChanges();
    nav?.querySelector<HTMLElement>('a')?.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(menuButton);
  });

  it('closes on the scrim', () => {
    const { fixture, element, menuButton, nav } = renderShell(statusOf());
    menuButton?.click();
    fixture.detectChanges();
    element.querySelector<HTMLElement>('.temp-scrim')?.click();
    fixture.detectChanges();
    expect(nav?.classList.contains('temp-rail-open')).toBe(false);
  });

  it('closes when a navigation completes', async () => {
    const { fixture, menuButton, nav } = renderShell(statusOf());
    menuButton?.click();
    fixture.detectChanges();
    await navigateTo(fixture, '/reports');
    expect(nav?.classList.contains('temp-rail-open')).toBe(false);
    expect(menuButton?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('App shell top bar arranging', () => {
  function arrangeButtons(element: HTMLElement): string[] {
    return Array.from(
      element.querySelectorAll('.temp-top-bar .temp-top-bar-button'),
    ).map((button) => button.textContent?.trim() ?? '');
  }

  it('offers Arrange only on a page with cards to arrange', () => {
    const { fixture, element } = renderShell(statusOf());
    expect(arrangeButtons(element)).toEqual([]);

    const arrangeMode = TestBed.inject(ArrangeMode);
    arrangeMode.offer(
      new CardArrangement(null, 'test', arrangeMode.isArranging),
    );
    fixture.detectChanges();

    expect(arrangeButtons(element)).toEqual(['Arrange']);
  });

  it('labels Arrange as pressed and adds Reset order while arranging', () => {
    const { fixture, element } = renderShell(statusOf());
    const arrangeMode = TestBed.inject(ArrangeMode);
    arrangeMode.offer(
      new CardArrangement(null, 'test', arrangeMode.isArranging),
    );
    fixture.detectChanges();

    element.querySelector<HTMLButtonElement>('[aria-pressed]')?.click();
    fixture.detectChanges();

    expect(arrangeButtons(element)).toEqual(['Reset order', 'Arrange']);
    expect(
      element.querySelector('[aria-pressed]')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });
});

describe('App shell in a virtual environment', () => {
  it('names the environment on every page, above the top bar', async () => {
    const { fixture, element, environmentBanner } = renderShell(
      statusOf(),
      true,
      'staging',
    );

    for (const url of ['/reports', '/zones']) {
      await navigateTo(fixture, url);
      expect(environmentBanner()?.textContent?.trim()).toBe(
        'Virtual environment: staging · no real equipment',
      );
    }
    expect(element.querySelector('.temp-content')?.firstElementChild).toBe(
      environmentBanner(),
    );
  });

  it('names whichever environment it is', () => {
    const { environmentBanner } = renderShell(statusOf(), true, 'layout-trial');
    expect(environmentBanner()?.textContent?.trim()).toBe(
      'Virtual environment: layout-trial · no real equipment',
    );
  });

  it('keeps saying so while the socket is down', () => {
    const { environmentBanner } = renderShell(null, false, 'staging');
    expect(environmentBanner()).not.toBeNull();
  });

  it('says next to the environment that a replay reports recorded readings', () => {
    const { environmentBanner, replayNotice } = renderShell(
      statusOf(),
      true,
      'sandbox',
      true,
    );
    expect(replayNotice()?.textContent?.trim()).toBe(
      'Replay: readings are recorded, not simulated',
    );
    expect(environmentBanner()?.contains(replayNotice())).toBe(true);
  });

  it('says nothing of a replay when the readings are simulated', () => {
    expect(
      renderShell(statusOf(), true, 'sandbox', false).replayNotice(),
    ).toBeNull();
  });

  it('shows no banner in production, nor before the server has said which it is', () => {
    expect(renderShell(statusOf()).environmentBanner()).toBeNull();
    TestBed.resetTestingModule();
    expect(renderShell(statusOf(), true, null).environmentBanner()).toBeNull();
  });
});

// A welded relay looks exactly like a burner that obeyed, so this banner is the only one to say so.
describe('App shell stuck-on banner', () => {
  const burnerStuckOn = statusOf({
    stuckOnControls: [
      {
        zoneSlug: 'greenhouse',
        zoneName: 'Greenhouse',
        role: 'co2_generator' as never,
        turnedOffAt: '2026-01-10T12:00:00.000Z',
        metric: 'co2',
        risenBy: 45.4,
      },
    ],
  });

  function stuckOnBanner(element: HTMLElement): HTMLElement | null {
    return element.querySelector<HTMLElement>('temp-stuck-on-banner .banner');
  }

  beforeEach(() => localStorage.clear());

  it('names the zone and the burner still running after it was turned off', () => {
    const { element } = renderShell(burnerStuckOn);
    const banner = stuckOnBanner(element);
    expect(banner?.querySelector('[role="alert"]')?.textContent).toBe(
      'Greenhouse: CO₂ generator still running after it was turned off',
    );
    expect(banner?.textContent).toContain('CO₂ has risen 45 ppm');
  });

  it('offers no way to hide it', () => {
    const { element } = renderShell(burnerStuckOn);
    expect(stuckOnBanner(element)?.querySelector('button')).toBeNull();
  });

  it('goes as soon as a status no longer lists the burner', () => {
    const { fixture, element, statusSignal } = renderShell(burnerStuckOn);
    statusSignal.set(statusOf());
    fixture.detectChanges();
    expect(stuckOnBanner(element)).toBeNull();
  });

  it('sits above the page beside the quiet-sensor banner', () => {
    const { element } = renderShell(burnerStuckOn);
    const host = stuckOnBanner(element)?.closest('temp-stuck-on-banner');
    expect(host?.parentElement).toBe(element.querySelector('.temp-content'));
  });
});

// A burner whose flame is out looks, to the relay, exactly like one that is heating.
describe('App shell no-progress banner', () => {
  const burnerNotHeating = statusOf({
    noProgressControls: [
      {
        zoneSlug: 'greenhouse',
        zoneName: 'Greenhouse',
        role: 'co2_generator' as never,
        turnedOnAt: '2026-01-10T10:00:00.000Z',
        metric: 'temperature',
        risenBy: -0.34,
      },
    ],
  });

  function noProgressBanner(element: HTMLElement): HTMLElement | null {
    return element.querySelector<HTMLElement>(
      'temp-no-progress-banner .banner',
    );
  }

  beforeEach(() => localStorage.clear());

  it('names the zone and the burner running without warming it', () => {
    const { element } = renderShell(burnerNotHeating);
    const banner = noProgressBanner(element);
    expect(banner?.querySelector('[role="alert"]')?.textContent).toBe(
      'Greenhouse: CO₂ generator running without warming the zone',
    );
    expect(banner?.textContent).toContain('temperature has fallen 0.3 °C');
  });

  it('offers no way to hide it', () => {
    const { element } = renderShell(burnerNotHeating);
    expect(noProgressBanner(element)?.querySelector('button')).toBeNull();
  });

  it('goes as soon as a status no longer lists the burner', () => {
    const { fixture, element, statusSignal } = renderShell(burnerNotHeating);
    statusSignal.set(statusOf());
    fixture.detectChanges();
    expect(noProgressBanner(element)).toBeNull();
  });

  it('sits above the page beside the other alarm banners', () => {
    const { element } = renderShell(burnerNotHeating);
    const host = noProgressBanner(element)?.closest('temp-no-progress-banner');
    expect(host?.parentElement).toBe(element.querySelector('.temp-content'));
  });
});

describe('App shell through the hub', () => {
  const NORTH_THROUGH_HUB: HubSiteContext = {
    site: { slug: 'north-greenhouse', displayName: 'North greenhouse' },
    allSitesAddress: 'https://tempestas.app/sites',
    otherSites: [],
  };
  const SOUTH_LINK = {
    slug: 'south-greenhouse',
    displayName: 'South greenhouse',
    openAddress: 'https://tempestas.app/sites/south-greenhouse/open',
  };

  function linksIn(nav: HTMLElement | null): [string, string | null][] {
    return Array.from(nav?.querySelectorAll('a') ?? []).map((link) => [
      link.textContent?.trim() ?? '',
      link.getAttribute('href'),
    ]);
  }

  it('shows the brand and nothing of a hub when none answered', () => {
    const { nav } = renderShell(statusOf());
    expect(nav?.querySelector('.temp-brand')?.textContent?.trim()).toBe(
      'tempestas',
    );
    expect(nav?.querySelector('.temp-hub')).toBeNull();
  });

  it("names the site in place of the brand, with All sites back to the hub's list", () => {
    const { nav } = renderShell(
      statusOf(),
      true,
      'production',
      false,
      NORTH_THROUGH_HUB,
    );
    expect(nav?.querySelector('.temp-brand')?.textContent?.trim()).toBe(
      'North greenhouse',
    );
    expect(linksIn(nav).slice(-1)).toEqual([
      ['All sites', 'https://tempestas.app/sites'],
    ]);
    expect(nav?.textContent).not.toContain('Your other sites');
  });

  it("lists the person's other sites, each opened through the hub", () => {
    const { nav } = renderShell(statusOf(), true, 'production', false, {
      ...NORTH_THROUGH_HUB,
      otherSites: [SOUTH_LINK],
    });
    const otherSites = nav?.querySelector(
      '[aria-labelledby="temp-hub-other-sites"]',
    );
    expect(otherSites?.textContent?.trim()).toBe('South greenhouse');
    expect(linksIn(nav).slice(-2)).toEqual([
      ['South greenhouse', 'https://tempestas.app/sites/south-greenhouse/open'],
      ['All sites', 'https://tempestas.app/sites'],
    ]);
  });
});
