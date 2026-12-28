import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { HubPerson } from '@tempestas/domain';
import { appRoutes } from './app.routes';
import { HubAuthService } from './core/hub-auth.service';
import { HubSitesService } from './core/hub-sites.service';
import { OWEN, VERA } from './testing/hub-people.fixtures';

function routerSignedInAs(person: HubPerson | null): Router {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter(appRoutes),
      {
        provide: HubAuthService,
        useValue: {
          person: signal(person).asReadonly(),
          loadPerson: async () => person,
          signOut: async () => undefined,
        },
      },
      {
        provide: HubSitesService,
        useValue: {
          listSites: async () => [],
          listAccess: async () => [],
          listPeople: async () => [],
        },
      },
    ],
  });
  return TestBed.inject(Router);
}

describe('the hub routes', () => {
  it('send someone who is not signed in to the sign-in page', async () => {
    const router = routerSignedInAs(null);
    await router.navigateByUrl('/');
    expect(router.url).toBe('/sign-in');
  });

  it('send a signed-in person from the sign-in page, or home, to their sites', async () => {
    const router = routerSignedInAs(VERA);
    await router.navigateByUrl('/sign-in');
    expect(router.url).toBe('/sites');
    await router.navigateByUrl('/');
    expect(router.url).toBe('/sites');
  });

  it('let only the owner onto the system page', async () => {
    const asViewer = routerSignedInAs(VERA);
    await asViewer.navigateByUrl('/system');
    expect(asViewer.url).toBe('/sites');
    TestBed.resetTestingModule();
    const asOwner = routerSignedInAs(OWEN);
    await asOwner.navigateByUrl('/system');
    expect(asOwner.url).toBe('/system');
    TestBed.resetTestingModule();
    const signedOut = routerSignedInAs(null);
    await signedOut.navigateByUrl('/system');
    expect(signedOut.url).toBe('/sign-in');
  });

  it('let only the owner onto the access page', async () => {
    const asViewer = routerSignedInAs(VERA);
    await asViewer.navigateByUrl('/access');
    expect(asViewer.url).toBe('/sites');
    TestBed.resetTestingModule();
    const asOwner = routerSignedInAs(OWEN);
    await asOwner.navigateByUrl('/access');
    expect(asOwner.url).toBe('/access');
    TestBed.resetTestingModule();
    const signedOut = routerSignedInAs(null);
    await signedOut.navigateByUrl('/access');
    expect(signedOut.url).toBe('/sign-in');
  });

  it('open a site by name only for someone signed in', async () => {
    const signedOut = routerSignedInAs(null);
    await signedOut.navigateByUrl('/sites/taldain/open');
    expect(signedOut.url).toBe('/sign-in');
  });

  it('show the refusal page to anyone, and send unknown paths home', async () => {
    const router = routerSignedInAs(null);
    await router.navigateByUrl('/refused');
    expect(router.url).toBe('/refused');
    await router.navigateByUrl('/no-such-page');
    expect(router.url).toBe('/sign-in');
  });
});
