import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { HubPerson } from '@tempestas/domain';
import { VERA } from '../testing/hub-people.fixtures';
import { HubAuthService } from './hub-auth.service';

const UNAUTHORIZED = { status: 401, statusText: 'Unauthorized' };

describe('HubAuthService', () => {
  let auth: HubAuthService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    auth = TestBed.inject(HubAuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function flushNext(
    url: string,
    body: HubPerson | null,
    options = {},
  ): Promise<void> {
    await Promise.resolve();
    http.expectOne(url).flush(body, options);
  }

  it('asks who is signed in', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', VERA);
    expect(await loading).toEqual(VERA);
    expect(auth.person()).toEqual(VERA);
  });

  it('refreshes once when the access cookie has lapsed, then asks again', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', null, UNAUTHORIZED);
    await flushNext('/api/auth/refresh', null, {
      status: 204,
      statusText: 'No Content',
    });
    await flushNext('/api/auth/me', VERA);
    expect(await loading).toEqual(VERA);
  });

  it('is signed out when the session cannot be refreshed', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', null, UNAUTHORIZED);
    await flushNext('/api/auth/refresh', null, UNAUTHORIZED);
    expect(await loading).toBeNull();
    expect(auth.person()).toBeNull();
  });

  it('passes on a failure that is not about signing in', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', null, {
      status: 500,
      statusText: 'Server Error',
    });
    await expect(loading).rejects.toMatchObject({ status: 500 });
  });

  it('forgets the person on sign-out', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', VERA);
    await loading;
    const signingOut = auth.signOut();
    await flushNext('/api/auth/sign-out', null, {
      status: 204,
      statusText: 'No Content',
    });
    await signingOut;
    expect(auth.person()).toBeNull();
  });
});
