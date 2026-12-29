import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  HUB_LIVE_EVENTS,
  HUB_LIVE_SOCKET_PATH,
  type HubSite,
} from '@tempestas/domain';
import { io, type Socket } from 'socket.io-client';
import { buildHubConfig, buildPerson } from '../../testing/hub.fixtures';
import { ACCESS_COOKIE } from '../auth/session-cookies';
import type { SessionsService } from '../auth/sessions.service';
import { AccessRevocations } from '../common/access-revocations';
import type { PersonEntity } from '../people/models';
import type { SiteHealthService } from './site-health.service';
import { isSitesFeedUpgrade, SitesFeed } from './sites-feed';
import type { SitesService } from './sites.service';

const HUB_ORIGIN = 'http://localhost:4300';
const VERA_SESSION = 'session-vera';
const OWEN_SESSION = 'session-owen';
const EVENT_TIMEOUT_MS = 5_000;
const QUIET_WAIT_MS = 200;

function siteNamed(slug: string): HubSite {
  return {
    slug,
    displayName: slug,
    hasViewerGrant: true,
    status: {
      reach: 'reachable',
      productVersion: '0.3.0',
      hubContract: '1.1',
      availableRelease: '0.4.0',
      reportsRelease: true,
      lastSeenAt: null,
      checkedAt: null,
    },
  };
}

class SignedInSessions {
  readonly people = new Map<string, PersonEntity>([
    [VERA_SESSION, buildPerson()],
    [OWEN_SESSION, buildPerson({ id: 'person-owner', isOwner: true })],
  ]);

  asSessionsService(): SessionsService {
    return {
      readSessionId: (token: string | undefined) =>
        token && this.people.has(token) ? token : null,
      findSignedInPerson: async (sessionId: string) =>
        this.people.get(sessionId) ?? null,
    } as unknown as SessionsService;
  }
}

describe('the sites feed', () => {
  const config = buildHubConfig({
    publicOrigin: new URL(HUB_ORIGIN),
    siteOrigin: new URL('http://localhost:7100'),
  });
  const openSockets: Socket[] = [];
  let sessions: SignedInSessions;
  let healthChanged: () => void;
  let revocations: AccessRevocations;
  let listVisibleTo: ReturnType<typeof vi.fn>;
  let feed: SitesFeed;
  let server: Server;
  let port: number;

  beforeEach(async () => {
    sessions = new SignedInSessions();
    revocations = new AccessRevocations();
    listVisibleTo = vi.fn(async (person: PersonEntity) =>
      person.isOwner
        ? [siteNamed('north-greenhouse'), siteNamed('south-greenhouse')]
        : [siteNamed('north-greenhouse')],
    );
    const health = {
      onChange: (listener: () => void) => {
        healthChanged = listener;
        return () => undefined;
      },
    } as unknown as SiteHealthService;
    feed = new SitesFeed(
      config,
      sessions.asSessionsService(),
      { listVisibleTo } as unknown as SitesService,
      health,
      revocations,
    );
    feed.onModuleInit();
    server = createServer();
    server.on('upgrade', (request, socket, head) => {
      if (feed.isFeedUpgrade(request)) {
        feed.handleUpgrade(request, socket, head);
        return;
      }
      socket.destroy();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    openSockets.splice(0).forEach((socket) => socket.disconnect());
    await feed.onModuleDestroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function connect(headers: Record<string, string>): Socket {
    const socket = io(`http://127.0.0.1:${port}`, {
      path: HUB_LIVE_SOCKET_PATH,
      transports: ['websocket'],
      extraHeaders: { host: `localhost:${port}`, ...headers },
      reconnection: false,
      forceNew: true,
    });
    openSockets.push(socket);
    return socket;
  }

  function connectAs(sessionId: string): Socket {
    return connect({
      origin: HUB_ORIGIN,
      cookie: `${ACCESS_COOKIE}=${sessionId}`,
    });
  }

  it('sends a signed-in person the sites they may see as soon as they connect', async () => {
    const vera = connectAs(VERA_SESSION);
    expect(await waitFor(vera, HUB_LIVE_EVENTS.sites)).toEqual([
      siteNamed('north-greenhouse'),
    ]);
    expect(listVisibleTo).toHaveBeenCalledWith(
      sessions.people.get(VERA_SESSION),
    );
  });

  it('pushes each watcher their own list again when a health read changes it', async () => {
    const vera = connectAs(VERA_SESSION);
    const owen = connectAs(OWEN_SESSION);
    await waitFor(vera, HUB_LIVE_EVENTS.sites);
    await waitFor(owen, HUB_LIVE_EVENTS.sites);
    const veraPush = waitFor(vera, HUB_LIVE_EVENTS.sites);
    const owenPush = waitFor(owen, HUB_LIVE_EVENTS.sites);
    healthChanged();
    expect(await veraPush).toHaveLength(1);
    expect(await owenPush).toHaveLength(2);
  });

  it.each([
    [
      'from a site’s subdomain',
      {
        origin: 'http://north-greenhouse.localhost:7100',
        cookie: `${ACCESS_COOKIE}=${VERA_SESSION}`,
      },
    ],
    ['with no origin', { cookie: `${ACCESS_COOKIE}=${VERA_SESSION}` }],
    ['signed out', { origin: HUB_ORIGIN }],
    [
      'with a session the hub does not know',
      { origin: HUB_ORIGIN, cookie: `${ACCESS_COOKIE}=forged` },
    ],
  ])('refuses a connection %s', async (_case, headers) => {
    const refused = connect(headers);
    await expect(waitFor(refused, 'connect_error')).resolves.toBeDefined();
    expect(listVisibleTo).not.toHaveBeenCalled();
    expect(feed.countWatchers()).toBe(0);
  });

  it('closes a watcher the moment its session is ended', async () => {
    const vera = connectAs(VERA_SESSION);
    await waitFor(vera, HUB_LIVE_EVENTS.sites);
    const disconnected = waitFor(vera, 'disconnect');
    revocations.announce({ kind: 'session', sessionId: VERA_SESSION });
    await disconnected;
    await waitUntil(() => feed.countWatchers() === 0);
  });

  it('closes a watcher whose session has gone by the next push, rather than pushing to it', async () => {
    const vera = connectAs(VERA_SESSION);
    await waitFor(vera, HUB_LIVE_EVENTS.sites);
    listVisibleTo.mockClear();
    sessions.people.delete(VERA_SESSION);
    const disconnected = waitFor(vera, 'disconnect');
    healthChanged();
    await disconnected;
    expect(listVisibleTo).not.toHaveBeenCalled();
  });

  it('sends the list again to the person whose grant was revoked, and to nobody else', async () => {
    const vera = connectAs(VERA_SESSION);
    const owen = connectAs(OWEN_SESSION);
    await waitFor(vera, HUB_LIVE_EVENTS.sites);
    await waitFor(owen, HUB_LIVE_EVENTS.sites);
    const owenPushes: unknown[] = [];
    owen.on(HUB_LIVE_EVENTS.sites, (sites: unknown) => owenPushes.push(sites));
    const veraPush = waitFor(vera, HUB_LIVE_EVENTS.sites);
    revocations.announce({
      kind: 'grant',
      siteId: 'site-north',
      personId: 'person-visitor',
    });
    await veraPush;
    await sleep(QUIET_WAIT_MS);
    expect(owenPushes).toEqual([]);
  });

  describe('a topic for the owner', () => {
    const topic = {
      event: HUB_LIVE_EVENTS.system,
      read: () => ({ upgrader: 'nuwa' }),
    };

    beforeEach(() => feed.addOwnerTopic(topic));

    it('reaches the owner on connect and at each push, and never a viewer', async () => {
      const vera = connectAs(VERA_SESSION);
      const veraHeard: unknown[] = [];
      vera.on(HUB_LIVE_EVENTS.system, (status: unknown) =>
        veraHeard.push(status),
      );
      await waitFor(vera, HUB_LIVE_EVENTS.sites);
      const owen = connectAs(OWEN_SESSION);
      expect(await waitFor(owen, HUB_LIVE_EVENTS.system)).toEqual(topic.read());

      const nextPush = waitFor(owen, HUB_LIVE_EVENTS.system);
      await feed.pushToOwners(topic);
      expect(await nextPush).toEqual(topic.read());
      await sleep(QUIET_WAIT_MS);
      expect(veraHeard).toEqual([]);
    });

    it('stops the moment the owner’s session has gone', async () => {
      const owen = connectAs(OWEN_SESSION);
      await waitFor(owen, HUB_LIVE_EVENTS.system);
      const heard: unknown[] = [];
      owen.on(HUB_LIVE_EVENTS.system, (status: unknown) => heard.push(status));
      sessions.people.delete(OWEN_SESSION);
      const disconnected = waitFor(owen, 'disconnect');
      await feed.pushToOwners(topic);
      await disconnected;
      expect(heard).toEqual([]);
    });
  });
});

describe('isSitesFeedUpgrade', () => {
  const siteOrigin = new URL('https://tempestas.app');

  function upgradeTo(host: string, url: string): IncomingMessage {
    return { headers: { host }, url } as IncomingMessage;
  }

  it('is the feed only at its path on the hub’s own address', () => {
    expect(
      isSitesFeedUpgrade(
        upgradeTo(
          'tempestas.app',
          `${HUB_LIVE_SOCKET_PATH}?EIO=4&transport=websocket`,
        ),
        siteOrigin,
      ),
    ).toBe(true);
    expect(
      isSitesFeedUpgrade(
        upgradeTo('north.tempestas.app', HUB_LIVE_SOCKET_PATH),
        siteOrigin,
      ),
    ).toBe(false);
    expect(
      isSitesFeedUpgrade(upgradeTo('tempestas.app', '/socket.io/'), siteOrigin),
    ).toBe(false);
  });
});

function waitFor(socket: Socket, event: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`No ${event} within ${EVENT_TIMEOUT_MS} ms`)),
      EVENT_TIMEOUT_MS,
    );
    socket.once(event, (payload: unknown) => {
      clearTimeout(timer);
      resolve(payload ?? event);
    });
  });
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + EVENT_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('The condition never held');
    }
    await sleep(10);
  }
}
