import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { HubPerson } from '@tempestas/domain';
import { appRoutes } from './app.routes';
import { HubAuthService } from './core/hub-auth.service';
import { VERA } from './testing/hub-people.fixtures';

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

  it('send a signed-in person from the sign-in page to home', async () => {
    const router = routerSignedInAs(VERA);
    await router.navigateByUrl('/sign-in');
    expect(router.url).toBe('/');
  });

  it('show the refusal page to anyone, and send unknown paths home', async () => {
    const router = routerSignedInAs(null);
    await router.navigateByUrl('/refused');
    expect(router.url).toBe('/refused');
    await router.navigateByUrl('/no-such-page');
    expect(router.url).toBe('/sign-in');
  });
});
