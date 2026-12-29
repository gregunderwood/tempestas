import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HUB_LIVE_EVENTS, HUB_LIVE_SOCKET_PATH } from '@tempestas/domain';
import { TALDAIN, VERA } from '../testing/hub-people.fixtures';
import { HubAuthService } from './hub-auth.service';
import { LiveFeedEndedError } from './hub-live.service';
import { HubSitesService } from './hub-sites.service';

const liveSocket = vi.hoisted(() => {
  const handlers = new Map<string, (payload?: unknown) => void>();
  return {
    handlers,
    options: undefined as unknown,
    isClosed: false,
    active: true,
    connectCalls: 0,
    on(event: string, handler: (payload?: unknown) => void) {
      handlers.set(event, handler);
    },
    emit(event: string, payload?: unknown) {
      handlers.get(event)?.(payload);
    },
    connect() {
      this.connectCalls += 1;
    },
    close() {
      this.isClosed = true;
    },
  };
});

vi.mock('socket.io-client', () => ({
  io: (options: unknown) => {
    liveSocket.options = options;
    return liveSocket;
  },
}));

describe('HubSitesService', () => {
  let sites: HubSitesService;
  let http: HttpTestingController;
  const auth = {
    renewSession: vi.fn(async () => true),
    isSessionCurrent: vi.fn(async () => false),
  };

  beforeEach(() => {
    liveSocket.handlers.clear();
    liveSocket.isClosed = false;
    liveSocket.active = true;
    liveSocket.connectCalls = 0;
    auth.renewSession.mockReset();
    auth.isSessionCurrent.mockReset();
    auth.isSessionCurrent.mockResolvedValue(false);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HubAuthService, useValue: auth },
      ],
    });
    sites = TestBed.inject(HubSitesService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('asks for the sites the person may see, the access list and the people', async () => {
    const listing = sites.listSites();
    http.expectOne('/api/sites').flush([TALDAIN]);
    expect(await listing).toEqual([TALDAIN]);
    const access = sites.listAccess();
    http.expectOne('/api/sites/access').flush([]);
    expect(await access).toEqual([]);
    const people = sites.listPeople();
    http.expectOne('/api/people').flush([VERA]);
    expect(await people).toEqual([VERA]);
  });

  it('listens for the pushed sites list on the hub’s own socket, over WebSocket only, until unsubscribed', () => {
    const received: unknown[] = [];
    const subscription = sites
      .watchSites()
      .subscribe((pushed) => received.push(pushed));
    expect(liveSocket.options).toEqual({
      path: HUB_LIVE_SOCKET_PATH,
      transports: ['websocket'],
    });
    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    expect(received).toEqual([{ kind: 'pushed', payload: [TALDAIN] }]);
    subscription.unsubscribe();
    expect(liveSocket.isClosed).toBe(true);
  });

  it('says the list is interrupted when the connection drops, until the next list arrives', () => {
    const received: unknown[] = [];
    const subscription = sites
      .watchSites()
      .subscribe((event) => received.push(event));
    liveSocket.emit('disconnect', 'transport close');
    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    expect(received).toEqual([
      { kind: 'interrupted' },
      { kind: 'pushed', payload: [TALDAIN] },
    ]);
    expect(auth.renewSession).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });

  it('says the list is interrupted when the first connection fails, and live once it connects, with no renewal while the session holds', async () => {
    auth.isSessionCurrent.mockResolvedValue(true);
    const received: unknown[] = [];
    const subscription = sites
      .watchSites()
      .subscribe((event) => received.push(event));
    liveSocket.emit('connect_error');
    expect(received).toEqual([{ kind: 'interrupted' }]);
    await vi.waitFor(() =>
      expect(auth.isSessionCurrent).toHaveBeenCalledTimes(1),
    );
    await Promise.resolve();
    liveSocket.emit('connect_error');
    await vi.waitFor(() =>
      expect(auth.isSessionCurrent).toHaveBeenCalledTimes(2),
    );
    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    expect(received).toEqual([
      { kind: 'interrupted' },
      { kind: 'interrupted' },
      { kind: 'pushed', payload: [TALDAIN] },
    ]);
    expect(auth.renewSession).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });

  it('keeps a failed first connection trying, with no renewal, when the hub cannot be asked about the session', async () => {
    auth.isSessionCurrent.mockRejectedValue(new Error('offline'));
    let hasEnded = false;
    const received: unknown[] = [];
    const subscription = sites.watchSites().subscribe({
      next: (event) => received.push(event),
      error: () => (hasEnded = true),
    });
    liveSocket.emit('connect_error');
    await vi.waitFor(() =>
      expect(auth.isSessionCurrent).toHaveBeenCalledTimes(1),
    );
    await Promise.resolve();
    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    expect(received).toEqual([
      { kind: 'interrupted' },
      { kind: 'pushed', payload: [TALDAIN] },
    ]);
    expect(auth.renewSession).not.toHaveBeenCalled();
    expect(hasEnded).toBe(false);
    subscription.unsubscribe();
  });

  it('renews the session and connects again when the hub closes the feed itself', async () => {
    auth.renewSession.mockResolvedValue(true);
    liveSocket.active = false;
    const subscription = sites.watchSites().subscribe();
    liveSocket.emit('disconnect', 'io server disconnect');
    await vi.waitFor(() => expect(liveSocket.connectCalls).toBe(1));
    expect(auth.renewSession).toHaveBeenCalledTimes(1);
    subscription.unsubscribe();
  });

  it('ends the feed when the hub closes it and will not renew the session', async () => {
    auth.renewSession.mockResolvedValue(false);
    liveSocket.active = false;
    const ended = new Promise<unknown>((resolve) =>
      sites.watchSites().subscribe({ error: resolve }),
    );
    liveSocket.emit('disconnect', 'io server disconnect');
    expect(await ended).toBeInstanceOf(LiveFeedEndedError);
    expect(liveSocket.connectCalls).toBe(0);
  });

  it('starts the feed again when the hub closed it and could not be reached to renew', async () => {
    auth.renewSession.mockRejectedValue(new Error('offline'));
    liveSocket.active = false;
    const subscription = sites.watchSites().subscribe();
    liveSocket.emit('disconnect', 'io server disconnect');
    await vi.waitFor(() => expect(liveSocket.connectCalls).toBe(1));
    subscription.unsubscribe();
  });

  it('ends the feed when the hub closes it again before any list after a renewal', async () => {
    auth.renewSession.mockResolvedValue(true);
    liveSocket.active = false;
    const ended = new Promise<unknown>((resolve) =>
      sites.watchSites().subscribe({ error: resolve }),
    );
    liveSocket.emit('disconnect', 'io server disconnect');
    await vi.waitFor(() => expect(liveSocket.connectCalls).toBe(1));
    liveSocket.emit('disconnect', 'io server disconnect');
    expect(await ended).toBeInstanceOf(LiveFeedEndedError);
    expect(auth.renewSession).toHaveBeenCalledTimes(1);
  });

  it('renews the session once when a reconnect fails and the hub no longer takes the session, and again only after a list arrives', async () => {
    auth.renewSession.mockResolvedValue(true);
    const subscription = sites.watchSites().subscribe();
    liveSocket.emit('connect_error');
    liveSocket.emit('connect_error');
    await vi.waitFor(() => expect(auth.renewSession).toHaveBeenCalledTimes(1));
    liveSocket.emit('connect_error');
    await Promise.resolve();
    expect(auth.renewSession).toHaveBeenCalledTimes(1);
    expect(liveSocket.connectCalls).toBe(0);
    liveSocket.emit('connect');
    liveSocket.emit('connect_error');
    await Promise.resolve();
    expect(auth.renewSession).toHaveBeenCalledTimes(1);
    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    liveSocket.emit('connect_error');
    await vi.waitFor(() => expect(auth.renewSession).toHaveBeenCalledTimes(2));
    subscription.unsubscribe();
  });

  it('starts a socket that gave up retrying again once a lapsed session is renewed', async () => {
    auth.renewSession.mockResolvedValue(true);
    liveSocket.active = false;
    const subscription = sites.watchSites().subscribe();
    liveSocket.emit('connect_error');
    await vi.waitFor(() => expect(liveSocket.connectCalls).toBe(1));
    subscription.unsubscribe();
  });

  it('ends the feed and closes the socket when the session lapsed and the hub will not renew it', async () => {
    auth.renewSession.mockResolvedValue(false);
    const ended = new Promise<unknown>((resolve) =>
      sites.watchSites().subscribe({ error: resolve }),
    );
    liveSocket.emit('connect_error');
    expect(await ended).toBeInstanceOf(LiveFeedEndedError);
    expect(liveSocket.isClosed).toBe(true);
  });

  it('keeps the feed when the hub cannot be reached to renew, and tries again on the next refusal', async () => {
    auth.renewSession.mockRejectedValueOnce(new Error('offline'));
    auth.renewSession.mockResolvedValueOnce(true);
    let hasEnded = false;
    const subscription = sites
      .watchSites()
      .subscribe({ error: () => (hasEnded = true) });
    liveSocket.emit('connect_error');
    await vi.waitFor(() => expect(auth.renewSession).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    liveSocket.emit('connect_error');
    await vi.waitFor(() => expect(auth.renewSession).toHaveBeenCalledTimes(2));
    expect(hasEnded).toBe(false);
    subscription.unsubscribe();
  });

  it('asks for a ticket to open a site', async () => {
    const asking = sites.requestTicket('taldain');
    const ticketRequest = http.expectOne('/api/sites/taldain/ticket');
    expect(ticketRequest.request.method).toBe('POST');
    const ticket = {
      ticket: 'abc',
      enterUrl: 'https://taldain.tempestas.app/.hub/enter?ticket=abc',
    };
    ticketRequest.flush(ticket);
    expect(await asking).toEqual(ticket);
  });

  it('grants only the viewer role, and revokes by person', async () => {
    const granting = sites.grantViewer('taldain', VERA.email);
    const grantRequest = http.expectOne('/api/sites/taldain/grants');
    expect(grantRequest.request.method).toBe('POST');
    expect(grantRequest.request.body).toEqual({
      email: VERA.email,
      role: 'viewer',
    });
    grantRequest.flush({});
    await granting;
    const revoking = sites.revoke('taldain', VERA.id);
    const revokeRequest = http.expectOne(
      `/api/sites/taldain/grants/${VERA.id}`,
    );
    expect(revokeRequest.request.method).toBe('DELETE');
    revokeRequest.flush(null);
    await revoking;
  });
});
