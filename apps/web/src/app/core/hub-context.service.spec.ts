import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import type { HubSiteContext } from '@tempestas/domain';
import { apiErrorInterceptor } from './api-error.interceptor';
import { HubContextService } from './hub-context.service';

const CONTEXT_PATH = '/.hub/context';
const NORTH_CONTEXT: HubSiteContext = {
  site: { slug: 'north-greenhouse', displayName: 'North greenhouse' },
  allSitesAddress: 'https://tempestas.app/sites',
  otherSites: [
    {
      slug: 'south-greenhouse',
      displayName: 'South greenhouse',
      openAddress: 'https://tempestas.app/sites/south-greenhouse/open',
    },
  ],
};
const DASHBOARD_PAGE =
  '<!doctype html><html><body><temp-root></temp-root></body></html>';

function setUp() {
  const snackBar = { open: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(withInterceptors([apiErrorInterceptor])),
      provideHttpClientTesting(),
      { provide: MatSnackBar, useValue: snackBar },
    ],
  });
  return {
    hub: TestBed.inject(HubContextService),
    http: TestBed.inject(HttpTestingController),
    snackBar,
  };
}

describe('HubContextService', () => {
  it('keeps the hub’s context when the hub answers', async () => {
    const { hub, http } = setUp();
    const loading = hub.load();
    http.expectOne(CONTEXT_PATH).flush(JSON.stringify(NORTH_CONTEXT));
    await loading;
    expect(hub.context()).toEqual(NORTH_CONTEXT);
  });

  it.each([
    ['the dashboard’s own page', DASHBOARD_PAGE],
    ['a body that is not JSON', 'not json'],
    ['JSON of another shape', JSON.stringify({ site: 'north-greenhouse' })],
    [
      'an address that is not on the web',
      JSON.stringify({
        ...NORTH_CONTEXT,
        allSitesAddress: 'javascript:alert(1)',
      }),
    ],
    [
      'another site with no way to open it',
      JSON.stringify({
        ...NORTH_CONTEXT,
        otherSites: [{ slug: 'south-greenhouse', displayName: 'South' }],
      }),
    ],
  ])('takes %s as no hub', async (_label, body) => {
    const { hub, http } = setUp();
    const loading = hub.load();
    http.expectOne(CONTEXT_PATH).flush(body);
    await loading;
    expect(hub.context()).toBeNull();
  });

  it('takes a 404 as no hub, and says nothing about it', async () => {
    const { hub, http, snackBar } = setUp();
    const loading = hub.load();
    http
      .expectOne(CONTEXT_PATH)
      .flush('{"code":"NOT_FOUND"}', { status: 404, statusText: 'Not Found' });
    await loading;
    expect(hub.context()).toBeNull();
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it('takes a network error as no hub, and says nothing about it', async () => {
    const { hub, http, snackBar } = setUp();
    const loading = hub.load();
    http.expectOne(CONTEXT_PATH).error(new ProgressEvent('error'));
    await loading;
    expect(hub.context()).toBeNull();
    expect(snackBar.open).not.toHaveBeenCalled();
  });
});
