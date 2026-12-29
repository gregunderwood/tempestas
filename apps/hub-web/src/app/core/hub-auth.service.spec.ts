import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { HubPerson } from '@tempestas/domain';
import { VERA } from '../testing/hub-people.fixtures';
import { HubAuthService, SESSION_RENEWAL_LOCK } from './hub-auth.service';

const UNAUTHORIZED = { status: 401, statusText: 'Unauthorized' };
const NO_CONTENT = { status: 204, statusText: 'No Content' };

// Grants one holder at a time, in the order asked, as the browser's lock manager does across tabs.
function createLockManager() {
  const requestedNames: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  return {
    requestedNames,
    request<T>(name: string, task: () => Promise<T>): Promise<T> {
      requestedNames.push(name);
      const held = queue.then(task);
      queue = held.catch(() => undefined);
      return held;
    },
  };
}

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

  afterEach(() => {
    vi.unstubAllGlobals();
    http.verify();
  });

  async function flushNext(
    url: string,
    body: HubPerson | null,
    options = {},
  ): Promise<void> {
    const request = await vi.waitFor(() => http.expectOne(url));
    request.flush(body, options);
  }

  it('asks who is signed in', async () => {
    const loading = auth.loadPerson();
    await flushNext('/api/auth/me', VERA);
    expect(await loading).toEqual(VERA);
    expect(auth.person()).toEqual(VERA);
  });

  it('says whether the hub still takes the session, without renewing it', async () => {
    const asking = auth.isSessionCurrent();
    await flushNext('/api/auth/me', VERA);
    expect(await asking).toBe(true);
    const askingAgain = auth.isSessionCurrent();
    await flushNext('/api/auth/me', null, UNAUTHORIZED);
    expect(await askingAgain).toBe(false);
    http.expectNone('/api/auth/refresh');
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

  it('sends one renewal when several are asked for at once, and a new one after it ends', async () => {
    const first = auth.renewSession();
    const second = auth.renewSession();
    await flushNext('/api/auth/refresh', null, NO_CONTENT);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    const later = auth.renewSession();
    await flushNext('/api/auth/refresh', null, NO_CONTENT);
    expect(await later).toBe(true);
  });

  it('renews under the lock every hub tab shares, so a second tab waits for the first tab’s new cookie', async () => {
    const otherTab = createLockManager();
    vi.stubGlobal('navigator', { locks: otherTab });
    let releaseOtherTab: () => void = () => undefined;
    const otherTabRenewal = otherTab.request(
      SESSION_RENEWAL_LOCK,
      () => new Promise<void>((resolve) => (releaseOtherTab = resolve)),
    );
    const renewing = auth.renewSession();
    await Promise.resolve();
    http.expectNone('/api/auth/refresh');
    releaseOtherTab();
    await otherTabRenewal;
    await flushNext('/api/auth/refresh', null, NO_CONTENT);
    expect(await renewing).toBe(true);
    expect(otherTab.requestedNames).toEqual([
      SESSION_RENEWAL_LOCK,
      SESSION_RENEWAL_LOCK,
    ]);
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
