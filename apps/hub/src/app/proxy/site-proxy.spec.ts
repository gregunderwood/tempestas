import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  ApiErrorCode,
  HUB_LIVE_SOCKET_PATH,
  type HubSiteContext,
  REALTIME_EVENTS,
} from '@tempestas/domain';
import type { Socket } from 'socket.io-client';
import {
  type RunningFakeLeader,
  startFakeLeader,
} from '../../testing/fake-leader';
import { buildHubConfig, buildSite } from '../../testing/hub.fixtures';
import {
  connectSiteWebSocket,
  openPollingSession,
  requestSite,
  sendRawToSite,
  type SiteAnswer,
} from '../../testing/site-client';
import { AccessRevocations } from '../common/access-revocations';
import type { HubConfig } from '../config/hub-config';
import { configureHubApp, HUB_APP_OPTIONS } from '../hub-app';
import type { SiteEntity } from '../sites/models';
import { isSitesFeedUpgrade, SitesFeed } from '../sites/sites-feed';
import { LeaderForwarder } from './leader-forwarder';
import { SiteAccessService, type SiteViewer } from './site-access.service';
import { SiteConnectionsService } from './site-connections.service';
import { SiteRequestHandler } from './site-request-handler';

const NORTH_HOST = 'north-greenhouse.localhost';
const SOUTH_HOST = 'south-greenhouse.localhost';
const NOWHERE_HOST = 'nowhere.localhost';
const VIEWER_COOKIE = '__Host-hub_site=vera-on-north';
const SOUTH_COOKIE = '__Host-hub_site=vera-on-south';
const WITH_AND_WITHOUT_SESSION: Record<string, string>[] = [
  { cookie: VIEWER_COOKIE },
  {},
];
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_BAD_GATEWAY = 502;
const READING_INTERVAL_MS = 100;
const SOCKET_EVENT_TIMEOUT_MS = 5_000;
const SMUGGLED_WRITE = [
  'POST /api/devices/1/on HTTP/1.1',
  'Host: leader',
  'Content-Length: 0',
  '',
  '',
].join('\r\n');

/** Stands in for the grant and session checks, which the Postgres spec covers; here only the proxy is under test. */
class GrantedViewers {
  readonly byCookieValue = new Map<string, SiteViewer>();

  constructor(readonly sites: SiteEntity[]) {}

  grant(cookieValue: string, site: SiteEntity): SiteViewer {
    const viewer: SiteViewer = {
      sessionId: `session-${cookieValue}`,
      personId: 'person-vera',
      site,
      accessEndsAt: new Date(Date.now() + 60_000),
    };
    this.byCookieValue.set(cookieValue, viewer);
    return viewer;
  }

  asAccessService(): Partial<SiteAccessService> {
    return {
      findSite: async (slug) =>
        this.sites.find((site) => site.slug === slug) ?? null,
      findLiveViewer: async (token, site) => {
        const viewer = token ? this.byCookieValue.get(token) : undefined;
        return viewer?.site.id === site.id ? viewer : null;
      },
      isStillLive: async (viewer) =>
        [...this.byCookieValue.values()].includes(viewer),
      describeContext: async (viewer) => describeContextFor(viewer.site),
    };
  }
}

function describeContextFor(site: SiteEntity): HubSiteContext {
  return {
    site: { slug: site.slug, displayName: site.displayName },
    allSitesAddress: 'http://localhost:4300/sites',
    otherSites: [],
  };
}

describe('the site proxy, between a viewer and a fake leader', () => {
  const north = buildSite({
    id: 'site-north',
    slug: 'north-greenhouse',
    displayName: 'North greenhouse',
    leaderAddress: '127.0.0.1',
  });
  const south = buildSite({
    id: 'site-south',
    slug: 'south-greenhouse',
    displayName: 'South greenhouse',
    leaderAddress: '127.0.0.1',
  });
  let leader: RunningFakeLeader;
  let app: NestExpressApplication;
  let hubPort: number;
  let viewers: GrantedViewers;
  let revocations: AccessRevocations;
  let connections: SiteConnectionsService;
  let config: HubConfig;
  const openSockets: Socket[] = [];
  const feedUpgrades: string[] = [];
  const feed: Pick<SitesFeed, 'isFeedUpgrade' | 'handleUpgrade'> = {
    isFeedUpgrade: (request) => isSitesFeedUpgrade(request, config.siteOrigin),
    handleUpgrade: (request, socket) => {
      feedUpgrades.push(`${request.headers.host}${request.url}`);
      socket.destroy();
    },
  };

  beforeAll(async () => {
    leader = await startFakeLeader({ readingIntervalMs: READING_INTERVAL_MS });
    viewers = new GrantedViewers([north, south]);
    config = buildHubConfig({
      siteOrigin: new URL('http://localhost:7100'),
      publicOrigin: new URL('http://localhost:4300'),
      leaderPort: leader.port,
    });
    const access = viewers.asAccessService() as SiteAccessService;
    revocations = new AccessRevocations();
    connections = new SiteConnectionsService(revocations, access);
    connections.onModuleInit();
    const handler = new SiteRequestHandler(
      config,
      access,
      connections,
      new LeaderForwarder(config, connections),
    );
    const testingModule = await Test.createTestingModule({
      providers: [
        { provide: SiteRequestHandler, useValue: handler },
        { provide: SitesFeed, useValue: feed },
      ],
    }).compile();
    app =
      testingModule.createNestApplication<NestExpressApplication>(
        HUB_APP_OPTIONS,
      );
    configureHubApp(app, config.trustedProxies);
    await app.listen(0, '127.0.0.1');
    hubPort = Number(new URL(await app.getUrl()).port);
  });

  beforeEach(() => {
    viewers.byCookieValue.clear();
    viewers.grant('vera-on-north', north);
    leader.requests.length = 0;
  });

  afterEach(() => {
    for (const socket of openSockets.splice(0)) {
      socket.disconnect();
    }
  });

  afterAll(async () => {
    connections?.onApplicationShutdown();
    await app?.close();
    await leader?.stop();
  });

  function askNorth(
    method: string,
    path: string,
    headers: Record<string, string> = { cookie: VIEWER_COOKIE },
  ): Promise<SiteAnswer> {
    return requestSite(hubPort, NORTH_HOST, { method, path, headers });
  }

  function connectWebSocket(
    host: string,
    cookie: string,
    socketPath?: string,
  ): Socket {
    const socket = connectSiteWebSocket(hubPort, host, cookie, socketPath);
    openSockets.push(socket);
    return socket;
  }

  function revokeVeraOnNorth(): void {
    const viewer = viewers.byCookieValue.get('vera-on-north');
    viewers.byCookieValue.delete('vera-on-north');
    revocations.announce({
      kind: 'grant',
      siteId: north.id,
      personId: viewer?.personId ?? '',
    });
  }

  describe('the viewer rule', () => {
    it('passes a look at any page or API answer on to the leader, without the hub cookie', async () => {
      const page = await askNorth('GET', '/');
      expect(page.status).toBe(HTTP_OK);
      expect(page.body).toContain('Fake leader');
      const nodes = await askNorth('GET', '/api/nodes');
      expect(JSON.parse(nodes.body)).toHaveLength(1);
      expect((await askNorth('HEAD', '/api/devices')).status).toBe(HTTP_OK);
      expect(
        leader.requests.map(({ method, path }) => `${method} ${path}`),
      ).toEqual(['GET /', 'GET /api/nodes', 'HEAD /api/devices']);
      for (const { headers } of leader.requests) {
        expect(headers.cookie).toBeUndefined();
        expect(headers.host).toBe(`127.0.0.1:${leader.port}`);
      }
    });

    it.each([
      ['POST', '/api/devices/1/on'],
      ['PUT', '/api/zones/zone-greenhouse'],
      ['PATCH', '/api/devices/1'],
      ['DELETE', '/api/nodes/node-north-pi'],
      ['OPTIONS', '/api/devices'],
      ['POST', '/api/socket.io/'],
      ['POST', '/socket.io/../api/devices/1/on'],
      ['POST', '/.hub/enter'],
      ['POST', '/.hub/context'],
    ])(
      'answers %s %s with 403, with or without a viewer session, and the leader hears nothing',
      async (method, path) => {
        for (const headers of WITH_AND_WITHOUT_SESSION) {
          const refused = await askNorth(method, path, headers);
          expect(refused.status).toBe(HTTP_FORBIDDEN);
          expect(JSON.parse(refused.body)).toMatchObject({
            code: ApiErrorCode.ViewerReadOnly,
          });
        }
        expect(leader.requests).toEqual([]);
      },
    );

    it('refuses a GET whose chunked body hides a write, and the leader hears nothing', async () => {
      const chunkedBody = [
        SMUGGLED_WRITE.length.toString(16),
        SMUGGLED_WRITE,
        '0',
        '',
        '',
      ].join('\r\n');
      const status = await sendRawToSite(
        hubPort,
        NORTH_HOST,
        [
          'GET /api/nodes HTTP/1.1',
          `Cookie: ${VIEWER_COOKIE}`,
          'Transfer-Encoding: chunked',
        ],
        chunkedBody,
      );
      expect(status).toBe(HTTP_FORBIDDEN);
      expect(leader.requests).toEqual([]);
    });

    it('refuses a GET whose Content-Length body hides a write, and the leader hears nothing', async () => {
      const status = await sendRawToSite(
        hubPort,
        NORTH_HOST,
        [
          'GET /api/nodes HTTP/1.1',
          `Cookie: ${VIEWER_COOKIE}`,
          `Content-Length: ${SMUGGLED_WRITE.length}`,
        ],
        SMUGGLED_WRITE,
      );
      expect(status).toBe(HTTP_FORBIDDEN);
      expect(leader.requests).toEqual([]);
    });

    it('refuses a WebSocket upgrade anywhere but /socket.io/, and the leader hears nothing', async () => {
      const refused = await requestSite(hubPort, NORTH_HOST, {
        path: '/api/devices',
        headers: {
          cookie: VIEWER_COOKIE,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
      }).catch((error: Error) => error);
      expect(refused).toMatchObject({ status: HTTP_FORBIDDEN });
      expect(leader.requests).toEqual([]);
    });
  });

  describe('the dashboard socket', () => {
    it('connects over a WebSocket and carries the readings the leader pushes', async () => {
      const socket = connectWebSocket(NORTH_HOST, VIEWER_COOKIE);
      const reading = await waitForEvent(socket, REALTIME_EVENTS.readingLatest);
      expect(reading).toMatchObject({ sensorId: 'scd4x' });
      expect(leader.requests).toContainEqual(
        expect.objectContaining({ isUpgrade: true }),
      );
      expect(connections.countOpen()).toBeGreaterThan(0);
    });

    it('connects by long polling, its POST included, and carries the readings', async () => {
      const session = await openPollingSession(
        hubPort,
        NORTH_HOST,
        VIEWER_COOKIE,
      );
      const answers = [await session.poll(), await session.poll()];
      expect(answers.map((answer) => answer.body).join('')).toContain(
        REALTIME_EVENTS.readingLatest,
      );
      expect(leader.requests.map(({ method }) => method)).toContain('POST');
      expect(
        leader.requests.every(({ path }) => path.startsWith('/socket.io/')),
      ).toBe(true);
    });

    it('passes a chunked polling POST on still framed as chunked', async () => {
      const session = await openPollingSession(
        hubPort,
        NORTH_HOST,
        VIEWER_COOKIE,
      );
      leader.requests.length = 0;
      const sent = await requestSite(hubPort, NORTH_HOST, {
        method: 'POST',
        path: `/socket.io/?EIO=4&transport=polling&sid=${session.sessionId}`,
        headers: {
          cookie: VIEWER_COOKIE,
          'content-type': 'text/plain;charset=UTF-8',
          'transfer-encoding': 'chunked',
        },
        body: '42["probe"]',
      });
      expect(sent.status).toBe(HTTP_OK);
      expect(leader.requests).toEqual([
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ 'transfer-encoding': 'chunked' }),
        }),
      ]);
    });

    it("leaves the sites feed's path on a site's subdomain to the viewer rule, so the hub's feed never answers there", async () => {
      const onSite = connectWebSocket(
        NORTH_HOST,
        VIEWER_COOKIE,
        HUB_LIVE_SOCKET_PATH,
      );
      await expect(
        waitForEvent(onSite, 'connect_error'),
      ).resolves.toBeDefined();
      expect(feedUpgrades).toEqual([]);
      expect(leader.requests).toEqual([]);
      const onHub = connectWebSocket('localhost', '', HUB_LIVE_SOCKET_PATH);
      await expect(waitForEvent(onHub, 'connect_error')).resolves.toBeDefined();
      expect(feedUpgrades).toEqual([
        expect.stringMatching(/^localhost:\d+\/api\/live\//),
      ]);
    });

    it('closes an open WebSocket the moment the grant is revoked, and refuses it again', async () => {
      const socket = connectWebSocket(NORTH_HOST, VIEWER_COOKIE);
      await waitForEvent(socket, 'connect');
      const disconnected = waitForEvent(socket, 'disconnect');
      revokeVeraOnNorth();
      await disconnected;
      expect(connections.countOpen()).toBe(0);
      const again = connectWebSocket(NORTH_HOST, VIEWER_COOKIE);
      await expect(waitForEvent(again, 'connect_error')).resolves.toBeDefined();
    });

    it('ends a long poll in flight the moment the grant is revoked, and refuses the next', async () => {
      const slowLeader = await startFakeLeader({ readingIntervalMs: 60_000 });
      const leaderPort = config.leaderPort;
      config.leaderPort = slowLeader.port;
      try {
        const session = await openPollingSession(
          hubPort,
          NORTH_HOST,
          VIEWER_COOKIE,
        );
        await session.poll();
        const held = session.poll().catch((error: Error) => error);
        await waitUntil(() => connections.countOpen() > 0);
        revokeVeraOnNorth();
        expect(await held).toBeInstanceOf(Error);
        expect((await session.poll()).status).toBe(HTTP_FORBIDDEN);
      } finally {
        config.leaderPort = leaderPort;
        await slowLeader.stop();
      }
    });
  });

  describe('who gets through', () => {
    it('refuses the dashboard with no session, and sends a person opening a page back to the hub', async () => {
      const call = await askNorth('GET', '/api/nodes', {});
      expect(call.status).toBe(HTTP_FORBIDDEN);
      expect(JSON.parse(call.body)).toMatchObject({
        code: ApiErrorCode.SiteAccessDenied,
      });
      const page = await askNorth('GET', '/', { accept: 'text/html' });
      expect(page.status).toBe(HTTP_FOUND);
      expect(page.headers.location).toBe(
        'http://localhost:4300/refused?reason=site-access',
      );
      expect(page.headers['set-cookie']?.join()).toMatch(
        /__Host-hub_site=;.*Expires=Thu, 01 Jan 1970/,
      );
      expect(leader.requests).toEqual([]);
    });

    it("refuses one site's session at another, over HTTP and WebSocket", async () => {
      viewers.grant('vera-on-south', south);
      expect(
        (
          await requestSite(hubPort, SOUTH_HOST, {
            path: '/',
            headers: { cookie: SOUTH_COOKIE },
          })
        ).status,
      ).toBe(HTTP_OK);
      leader.requests.length = 0;
      const crossed = await requestSite(hubPort, SOUTH_HOST, {
        path: '/api/nodes',
        headers: { cookie: VIEWER_COOKIE },
      });
      expect(crossed.status).toBe(HTTP_FORBIDDEN);
      const socket = connectWebSocket(SOUTH_HOST, VIEWER_COOKIE);
      await expect(
        waitForEvent(socket, 'connect_error'),
      ).resolves.toBeDefined();
      expect(leader.requests).toEqual([]);
    });

    it("answers the hub's context to a live viewer from the hub itself, never cached and never from the leader", async () => {
      const context = await askNorth('GET', '/.hub/context');
      expect(context.status).toBe(HTTP_OK);
      expect(context.headers['content-type']).toMatch(/^application\/json/);
      expect(context.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(context.body)).toEqual(describeContextFor(north));
      expect(leader.requests).toEqual([]);
    });

    it("refuses the context with no session, with a revoked grant, and with another site's session, as it refuses the dashboard", async () => {
      viewers.grant('vera-on-south', south);
      const signedOut = await askNorth('GET', '/.hub/context', {});
      const crossed = await requestSite(hubPort, SOUTH_HOST, {
        path: '/.hub/context',
        headers: { cookie: VIEWER_COOKIE },
      });
      revokeVeraOnNorth();
      const revoked = await askNorth('GET', '/.hub/context');
      for (const refused of [signedOut, crossed, revoked]) {
        expect(refused.status).toBe(HTTP_FORBIDDEN);
        expect(JSON.parse(refused.body)).toMatchObject({
          code: ApiErrorCode.SiteAccessDenied,
        });
      }
      expect(leader.requests).toEqual([]);
    });

    it('answers 404 for a subdomain that is no site, and for any other hub path on a site', async () => {
      const nowhere = await requestSite(hubPort, NOWHERE_HOST, {
        path: '/',
        headers: { cookie: VIEWER_COOKIE },
      });
      expect(nowhere.status).toBe(HTTP_NOT_FOUND);
      expect((await askNorth('GET', '/.hub/anything')).status).toBe(
        HTTP_NOT_FOUND,
      );
      expect((await askNorth('HEAD', '/.hub/context')).status).toBe(
        HTTP_NOT_FOUND,
      );
      expect((await askNorth('GET', '/.hub/context/more')).status).toBe(
        HTTP_NOT_FOUND,
      );
      expect(leader.requests).toEqual([]);
    });

    it('answers 404 for a name under the sites that is no valid site, and never hands it to the hub', async () => {
      const notASlug = await requestSite(hubPort, 'x_y.localhost', {
        path: '/internal/tls-allowed?domain=north-greenhouse.localhost',
      });
      expect(notASlug.status).toBe(HTTP_NOT_FOUND);
      expect(JSON.parse(notASlug.body)).toMatchObject({
        code: ApiErrorCode.NotFound,
      });
      expect(leader.requests).toEqual([]);
    });

    it("leaves a request for the hub's own address to the hub", async () => {
      const own = await requestSite(hubPort, 'localhost', {
        path: '/api/devices',
        method: 'POST',
      });
      expect(own.status).toBe(HTTP_NOT_FOUND);
      expect(leader.requests).toEqual([]);
    });

    it('answers 502 when the leader cannot be reached', async () => {
      const leaderPort = config.leaderPort;
      config.leaderPort = 1;
      try {
        const unreachable = await askNorth('GET', '/api/nodes');
        expect(unreachable.status).toBe(HTTP_BAD_GATEWAY);
        expect(JSON.parse(unreachable.body)).toMatchObject({
          code: ApiErrorCode.SiteUnreachable,
        });
      } finally {
        config.leaderPort = leaderPort;
      }
    });
  });

  describe('the sweep', () => {
    it('closes a connection whose access has lapsed without a revoke', async () => {
      const socket = connectWebSocket(NORTH_HOST, VIEWER_COOKIE);
      await waitForEvent(socket, 'connect');
      const disconnected = waitForEvent(socket, 'disconnect');
      viewers.byCookieValue.clear();
      await connections.sweep();
      await disconnected;
      expect(connections.countOpen()).toBe(0);
    });
  });
});

function waitForEvent(socket: Socket, event: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`No ${event} within ${SOCKET_EVENT_TIMEOUT_MS} ms`)),
      SOCKET_EVENT_TIMEOUT_MS,
    );
    socket.once(event, (payload: unknown) => {
      clearTimeout(timer);
      resolve(payload ?? event);
    });
  });
}

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + SOCKET_EVENT_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
