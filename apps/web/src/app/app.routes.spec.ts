import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { appRoutes } from './app.routes';
import { RealtimeService } from './core/realtime.service';
import { createFakeRealtime } from './testing/fake-realtime';

// These specs check redirects; cold imports of the real report screens only cost time.
vi.mock('./features/reports/reports-page', async () => {
  const { StubRouteComponent } = await import('./testing/stub-route-component');
  return { ReportsPage: StubRouteComponent };
});

vi.mock('./features/reports/report-tabs', async (importOriginal) => {
  const { StubRouteComponent } = await import('./testing/stub-route-component');
  const original =
    await importOriginal<typeof import('./features/reports/report-tabs')>();
  return {
    ...original,
    REPORT_TABS: original.REPORT_TABS.map((tab) => ({
      ...tab,
      loadComponent: () => Promise.resolve(StubRouteComponent),
    })),
  };
});

async function landingUrlFor(url: string): Promise<string> {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter(appRoutes),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: RealtimeService, useValue: createFakeRealtime() },
    ],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  return TestBed.inject(Router).url;
}

describe('appRoutes', () => {
  it('opens the reports screen on its first report', async () => {
    expect(await landingUrlFor('/reports')).toBe('/reports/runtime');
  });

  it('sends an old readings bookmark to the reports screen', async () => {
    expect(await landingUrlFor('/readings')).toBe('/reports/runtime');
  });
});
