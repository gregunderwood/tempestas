import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ApiErrorCode,
  HUB_LIVE_EVENTS,
  HUB_LIVE_SOCKET_PATH,
  type HubPerson,
  type HubSessionSummary,
  type HubSite,
  type HubSiteAccess,
  type HubSiteTicket,
  type HubSystemStatus,
} from '@tempestas/domain';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { TAKEN_BACK_AFTER_MILLISECONDS } from '@tempestas/system-upgrade';
import { DataSource } from 'typeorm';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import {
  type RunningFakeLeader,
  startFakeLeader,
} from '../testing/fake-leader';
import {
  connectSiteWebSocket,
  openPollingSession,
  requestSite,
  type SiteAnswer,
} from '../testing/site-client';
import { hashSecretToken } from './common/secret-tokens';
import { SiteConnectionsService } from './proxy/site-connections.service';
import { SITE_COOKIE } from './proxy/site-cookie';
import {
  type RunningFakeIssuer,
  startFakeOidcIssuer,
} from '../testing/fake-oidc-issuer';
import { followAuthorization } from '../testing/follow-authorization';
import { createMigrationDataSource } from '../migrate';
import { createHubDatabase } from '../migrations/round-trip/hub-databases';
import { AppModule } from './app.module';
import { HUB_CONFIG } from './config/config.module';
import type { HubConfig } from './config/hub-config';
import { configureHubApp, HUB_APP_OPTIONS } from './hub-app';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './auth/session-cookies';
import { PeopleService } from './people/people.service';
import { SiteHealthService } from './sites/site-health.service';
import { type RemovedSite, SitesService } from './sites/sites.service';
import { HubSystemService } from './system/hub-system.service';
import { HubSystemSettings } from './system/hub-system-settings';
import { NUWA_REQUEST_FILE, NuwaUpgradePath } from './system/nuwa-upgrade-path';
import { UpgradePath } from './system/upgrade-path';

const DATABASE = 'hub_api';
const CLIENT_ID = 'hub-api-specs';
const CLIENT_SECRET = 'hub-api-specs-secret';
const OWNER = 'owner@example.com';
const VISITOR = 'visitor@example.com';
const STRANGER = 'stranger@example.com';
const HTTP_NO_CONTENT = 204;
const HTTP_FOUND = 302;
const REVOKE_IN_FLIGHT_MS = 300;
const GRANT_IN_FLIGHT_MS = 300;
const READING_INTERVAL_MS = 100;
const SOCKET_EVENT_TIMEOUT_MS = 5_000;
const NORTH_HOST = 'north-greenhouse.localhost';
const SOUTH_HOST = 'south-greenhouse.localhost';
const RETIRED_HOST = 'retired-greenhouse.localhost';
const RUNNING_RELEASE = '0.5.0';
const OFFERED_RELEASE = '0.6.0';

/** nuwa's real request folder and status, with a release on offer that drops contract 1.0. */
class OfferingUpgradePath extends NuwaUpgradePath {
  override async readReleaseSource() {
    return {
      sourceUri: null,
      available: {
        version: OFFERED_RELEASE,
        signedAt: '2026-12-26T15:00:00.000Z',
        notes: null,
        packages: [],
        hubContractRange: { major: 1, oldestMinor: 1, newestMinor: 2 },
      },
      problem: null,
      mirrorSync: null,
    };
  }
}

type CookieJar = Map<string, string>;

describe('the hub API, signed in through the fake issuer', () => {
  let app: NestExpressApplication;
  let issuer: RunningFakeIssuer;
  let leader: RunningFakeLeader;
  let origin: URL;
  let port: number;
  let nuwaFolder: string;

  beforeAll(async () => {
    const readSetting = createHubDatabase(DATABASE);
    const migrations =
      await createMigrationDataSource(readSetting).initialize();
    await migrations.runMigrations();
    await migrations.destroy();

    nuwaFolder = mkdtempSync(join(tmpdir(), 'hub-api-nuwa-'));
    port = await findFreePort();
    origin = new URL(`http://127.0.0.1:${port}`);
    leader = await startFakeLeader({ readingIntervalMs: READING_INTERVAL_MS });
    issuer = await startFakeOidcIssuer({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUris: [new URL('/api/auth/callback', origin).href],
      accounts: [],
    });
    Object.assign(process.env, {
      DATABASE_HOST: readSetting('DATABASE_HOST'),
      DATABASE_PORT: readSetting('DATABASE_PORT'),
      DATABASE_USER: readSetting('DATABASE_USER'),
      DATABASE_PASSWORD: readSetting('DATABASE_PASSWORD'),
      DATABASE_NAME: DATABASE,
      HUB_PUBLIC_ORIGIN: origin.href,
      HUB_SITE_ORIGIN: `http://localhost:${port}`,
      HUB_LEADER_PORT: String(leader.port),
      HUB_SITE_HEALTH_TIMEOUT_SECONDS: '1',
      HUB_OWNER_EMAIL: OWNER,
      HUB_SESSION_KEY: 'a-session-key-for-the-api-spec-that-is-long-enough',
      OIDC_ISSUER_URL: issuer.issuerUrl.href,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      HUB_UPGRADER: 'nuwa',
      HUB_RELEASE_REQUESTS: nuwaFolder,
      HUB_RELEASE_STATUS_FILE: join(nuwaFolder, 'status.json'),
      TEMPESTAS_STAND_IN_RUNNING_RELEASE: RUNNING_RELEASE,
    });
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(UpgradePath)
      .useFactory({
        inject: [HubSystemSettings],
        factory: (settings: HubSystemSettings) =>
          new OfferingUpgradePath(settings),
      })
      .compile();
    app =
      testingModule.createNestApplication<NestExpressApplication>(
        HUB_APP_OPTIONS,
      );
    configureHubApp(app, app.get<HubConfig>(HUB_CONFIG).trustedProxies);
    await app.listen(port, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await issuer?.stop();
    await leader?.stop();
    rmSync(nuwaFolder, { recursive: true, force: true });
  });

  function request(
    path: string,
    jar: CookieJar = new Map(),
    init: RequestInit = {},
  ): Promise<Response> {
    const cookieHeader = [...jar]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    return fetch(new URL(path, origin), {
      redirect: 'manual',
      ...init,
      headers: {
        cookie: cookieHeader,
        'content-type': 'application/json',
        origin: origin.origin,
        ...init.headers,
      },
    }).then((response) => {
      storeCookies(response, jar);
      return response;
    });
  }

  async function signIn(
    email: string,
    jar: CookieJar = new Map(),
  ): Promise<Response> {
    const started = await request('/api/auth/sign-in', jar);
    const callback = await followAuthorization(
      new URL(started.headers.get('location') ?? ''),
      email,
    );
    return request(callback.pathname + callback.search, jar);
  }

  it('reports healthy with its database reachable', async () => {
    const response = await request('/api/health');
    expect(await response.json()).toEqual({
      status: 'ok',
      isDatabaseReachable: true,
    });
  });

  it('signs the configured owner in with host-only, secure, HTTP-only cookies', async () => {
    const jar: CookieJar = new Map();
    const callback = await signIn(OWNER, jar);
    expect(callback.status).toBe(HTTP_FOUND);
    expect(callback.headers.get('location')).toBe(new URL('/', origin).href);
    const setCookies = callback.headers.getSetCookie();
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
      const cookie =
        setCookies.find((header) => header.startsWith(`${name}=`)) ?? '';
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; Secure/);
      expect(cookie).toMatch(/; Path=\//);
      expect(cookie).not.toMatch(/Domain=/i);
    }
    const me = await (await request('/api/auth/me', jar)).json();
    expect(me).toMatchObject({ email: OWNER, isOwner: true });
  });

  it('turns away someone who was not invited, and keeps no record of them', async () => {
    const callback = await signIn(STRANGER);
    expect(callback.headers.get('location')).toBe(
      new URL('/refused?reason=not-invited', origin).href,
    );
    const owner: CookieJar = new Map();
    await signIn(OWNER, owner);
    const people = (await (
      await request('/api/people', owner)
    ).json()) as HubPerson[];
    expect(people.map((person) => person.email)).not.toContain(STRANGER);
  });

  it('refuses a callback from a browser that did not start the sign-in', async () => {
    const started = await request('/api/auth/sign-in');
    const callback = await followAuthorization(
      new URL(started.headers.get('location') ?? ''),
      OWNER,
    );
    const response = await request(callback.pathname + callback.search);
    expect(response.headers.get('location')).toBe(
      new URL('/sign-in?failed=1', origin).href,
    );
    expect(response.headers.getSetCookie().join()).not.toContain(
      `${ACCESS_COOKIE}=`,
    );
  });

  it('lets the owner invite someone, who can then sign in but not manage the hub', async () => {
    const owner: CookieJar = new Map();
    await signIn(OWNER, owner);
    const invitation = await request('/api/people/invitations', owner, {
      method: 'POST',
      body: JSON.stringify({ email: VISITOR }),
    });
    expect(await invitation.json()).toMatchObject({
      email: VISITOR,
      isOwner: false,
    });
    const again = await request('/api/people/invitations', owner, {
      method: 'POST',
      body: JSON.stringify({ email: 'Visitor@Example.com' }),
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      code: ApiErrorCode.PersonAlreadyInvited,
    });
    const malformed = await request('/api/people/invitations', owner, {
      method: 'POST',
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    expect(malformed.status).toBe(400);

    const visitor: CookieJar = new Map();
    await signIn(VISITOR, visitor);
    expect(await (await request('/api/auth/me', visitor)).json()).toMatchObject(
      {
        email: VISITOR,
        isOwner: false,
      },
    );
    const forbidden = await request('/api/people', visitor);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      code: ApiErrorCode.OwnerOnly,
    });
  });

  it('answers 401 NOT_SIGNED_IN with no session', async () => {
    const response = await request('/api/auth/me');
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      code: ApiErrorCode.NotSignedIn,
    });
  });

  it('rotates the refresh token, and a replayed one ends the session', async () => {
    const jar: CookieJar = new Map();
    await signIn(OWNER, jar);
    const firstRefreshToken = jar.get(REFRESH_COOKIE) ?? '';
    expect(
      (await request('/api/auth/refresh', jar, { method: 'POST' })).status,
    ).toBe(HTTP_NO_CONTENT);
    expect(jar.get(REFRESH_COOKIE)).not.toBe(firstRefreshToken);

    const thief: CookieJar = new Map([[REFRESH_COOKIE, firstRefreshToken]]);
    expect(
      (await request('/api/auth/refresh', thief, { method: 'POST' })).status,
    ).toBe(401);
    expect((await request('/api/auth/me', jar)).status).toBe(401);
  });

  it('signs out, after which the session no longer works', async () => {
    const jar: CookieJar = new Map();
    await signIn(OWNER, jar);
    const accessToken = jar.get(ACCESS_COOKIE) ?? '';
    expect(
      (await request('/api/auth/sign-out', jar, { method: 'POST' })).status,
    ).toBe(HTTP_NO_CONTENT);
    const stale: CookieJar = new Map([[ACCESS_COOKIE, accessToken]]);
    expect((await request('/api/auth/me', stale)).status).toBe(401);
  });

  it('signs out with cookies copied before a refresh, which ends the session they were copied from', async () => {
    const jar: CookieJar = new Map();
    await signIn(OWNER, jar);
    const copiedBeforeRefresh: CookieJar = new Map(jar);
    expect(
      (await request('/api/auth/refresh', jar, { method: 'POST' })).status,
    ).toBe(HTTP_NO_CONTENT);
    expect(
      (
        await request('/api/auth/sign-out', copiedBeforeRefresh, {
          method: 'POST',
        })
      ).status,
    ).toBe(HTTP_NO_CONTENT);
    expect((await request('/api/auth/me', jar)).status).toBe(401);
  });

  it("refuses a change from any page but the hub's own, and a form-encoded body", async () => {
    const owner: CookieJar = new Map();
    await signIn(OWNER, owner);
    const invite = (headers: Record<string, string>, body: string) =>
      request('/api/people/invitations', owner, {
        method: 'POST',
        headers,
        body,
      });
    const asJson = JSON.stringify({ email: 'forged@example.com' });
    for (const foreignOrigin of [
      'https://evil.example',
      `${origin.protocol}//site.${origin.host}`,
    ]) {
      const refused = await invite({ origin: foreignOrigin }, asJson);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        code: ApiErrorCode.ForeignOrigin,
      });
    }
    const asForm = await invite(
      { 'content-type': 'application/x-www-form-urlencoded' },
      'email=forged%40example.com',
    );
    expect(asForm.status).toBe(400);
    const people = (await (
      await request('/api/people', owner)
    ).json()) as HubPerson[];
    expect(people.map((person) => person.email)).not.toContain(
      'forged@example.com',
    );
  });

  it("lets the owner see live sessions and end someone else's at once", async () => {
    const owner: CookieJar = new Map();
    await signIn(OWNER, owner);
    const visitor: CookieJar = new Map();
    await signIn(VISITOR, visitor);
    const sessions = (await (
      await request('/api/sessions', owner)
    ).json()) as HubSessionSummary[];
    const visitorSession = sessions.find(
      (session) => session.personEmail === VISITOR,
    );
    expect(visitorSession).toBeDefined();
    const revoked = await request(
      `/api/sessions/${visitorSession?.id}`,
      owner,
      {
        method: 'DELETE',
      },
    );
    expect(revoked.status).toBe(HTTP_NO_CONTENT);
    expect((await request('/api/auth/me', visitor)).status).toBe(401);
  });

  describe('sites and viewer grants', () => {
    const VIEWER = 'viewer@example.com';
    const NEWCOMER = 'newcomer@example.com';
    let viewerId: string;
    const owner: CookieJar = new Map();
    const viewer: CookieJar = new Map();
    const newcomer: CookieJar = new Map();

    beforeAll(async () => {
      const sites = app.get(SitesService);
      await sites.enter({
        slug: 'taldain',
        displayName: 'Taldain',
        leaderAddress: '100.64.0.50',
      });
      await sites.enter({
        slug: 'elantris',
        displayName: 'Elantris',
        leaderAddress: '100.64.0.51',
      });
      const people = app.get(PeopleService);
      viewerId = (await people.invite(VIEWER, null)).id;
      await people.invite(NEWCOMER, null);
      await signIn(OWNER, owner);
      await signIn(VIEWER, viewer);
      await signIn(NEWCOMER, newcomer);
    });

    function grant(
      jar: CookieJar,
      slug: string,
      body: Record<string, unknown>,
    ): Promise<Response> {
      return request(`/api/sites/${slug}/grants`, jar, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    }

    function revoke(jar: CookieJar, slug: string): Promise<Response> {
      return request(`/api/sites/${slug}/grants/${viewerId}`, jar, {
        method: 'DELETE',
      });
    }

    function askForTicket(jar: CookieJar, slug: string): Promise<Response> {
      return request(`/api/sites/${slug}/ticket`, jar, { method: 'POST' });
    }

    async function listSites(jar: CookieJar): Promise<string[]> {
      const sites = (await (
        await request('/api/sites', jar)
      ).json()) as HubSite[];
      return sites.map((site) => site.slug);
    }

    async function countTickets(): Promise<number> {
      const [{ count }] = (await app
        .get(DataSource)
        .query('SELECT count(*)::int AS count FROM site_tickets')) as {
        count: number;
      }[];
      return count;
    }

    it('answers 401 to anyone signed out, for the list and for a ticket', async () => {
      expect((await request('/api/sites')).status).toBe(401);
      const ticket = await askForTicket(new Map(), 'taldain');
      expect(ticket.status).toBe(401);
      expect(await ticket.json()).toMatchObject({
        code: ApiErrorCode.NotSignedIn,
      });
    });

    it('refuses any role but viewer with 400, and grants nothing', async () => {
      for (const body of [
        { email: VIEWER, role: 'operator' },
        { email: VIEWER, role: 'owner' },
        { email: VIEWER },
      ]) {
        expect((await grant(owner, 'taldain', body)).status).toBe(400);
      }
      expect(await listSites(viewer)).toEqual([]);
    });

    it('answers 403 OWNER_ONLY when anyone but the owner grants, revokes or lists access', async () => {
      for (const response of [
        await grant(viewer, 'taldain', { email: VIEWER, role: 'viewer' }),
        await revoke(viewer, 'taldain'),
        await request('/api/sites/access', viewer),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: ApiErrorCode.OwnerOnly,
        });
      }
      expect(await listSites(viewer)).toEqual([]);
    });

    it('shows the owner every site, and someone with no grants none', async () => {
      expect(await listSites(owner)).toEqual(['elantris', 'taldain']);
      expect(await listSites(newcomer)).toEqual([]);
    });

    it('lets the owner grant viewer on one site once, after which the viewer sees that site and nothing else', async () => {
      const [first, second] = await Promise.all([
        grant(owner, 'taldain', { email: VIEWER, role: 'viewer' }),
        grant(owner, 'taldain', { email: VIEWER, role: 'viewer' }),
      ]);
      expect([first.status, second.status].sort()).toEqual([201, 409]);
      expect(await listSites(viewer)).toEqual(['taldain']);
      expect(await listSites(newcomer)).toEqual([]);
    });

    it('issues a ticket for a granted site, and 403 SITE_ACCESS_DENIED with no ticket written for any other', async () => {
      const issued = await askForTicket(viewer, 'taldain');
      expect(issued.status).toBe(201);
      expect(((await issued.json()) as HubSiteTicket).ticket).toMatch(
        /^[\w-]{43}$/,
      );
      const ticketsBefore = await countTickets();
      for (const [jar, slug] of [
        [viewer, 'elantris'],
        [newcomer, 'taldain'],
        [owner, 'taldain'],
      ] as const) {
        const refused = await askForTicket(jar, slug);
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({
          code: ApiErrorCode.SiteAccessDenied,
        });
      }
      expect(await countTickets()).toBe(ticketsBefore);
    });

    it('answers 404 for a site nobody entered, and writes no ticket', async () => {
      const ticketsBefore = await countTickets();
      const unknown = await askForTicket(viewer, 'nowhere');
      expect(unknown.status).toBe(404);
      expect(await countTickets()).toBe(ticketsBefore);
      expect(
        (await grant(owner, 'nowhere', { email: VIEWER, role: 'viewer' }))
          .status,
      ).toBe(404);
    });

    it('revokes, after which the next request gets no site and no ticket, and the history says who did what', async () => {
      expect((await revoke(owner, 'taldain')).status).toBe(HTTP_NO_CONTENT);
      expect((await revoke(owner, 'taldain')).status).toBe(404);
      expect(await listSites(viewer)).toEqual([]);
      const ticketsBefore = await countTickets();
      expect((await askForTicket(viewer, 'taldain')).status).toBe(403);
      expect(await countTickets()).toBe(ticketsBefore);

      const access = (await (
        await request('/api/sites/access', owner)
      ).json()) as HubSiteAccess[];
      const taldain = access.find((entry) => entry.site.slug === 'taldain');
      expect(taldain?.grants).toEqual([]);
      expect(
        taldain?.history.map((event) => [
          event.action,
          event.role,
          event.personEmail,
          event.actedByEmail,
        ]),
      ).toEqual([
        ['revoked', 'viewer', VIEWER, OWNER],
        ['granted', 'viewer', VIEWER, OWNER],
      ]);
    });

    it('waits for a revoke in flight, then refuses the ticket and writes none', async () => {
      expect(
        (await grant(owner, 'elantris', { email: VIEWER, role: 'viewer' }))
          .status,
      ).toBe(201);
      const ticketsBefore = await countTickets();
      const revokeInFlight = app.get(DataSource).createQueryRunner();
      await revokeInFlight.startTransaction();
      await revokeInFlight.query(
        `DELETE FROM site_grants WHERE person_id = $1
           AND site_id = (SELECT id FROM sites WHERE slug = 'elantris')`,
        [viewerId],
      );
      const askedDuringRevoke = askForTicket(viewer, 'elantris');
      await new Promise((resolve) => setTimeout(resolve, REVOKE_IN_FLIGHT_MS));
      await revokeInFlight.commitTransaction();
      await revokeInFlight.release();
      expect((await askedDuringRevoke).status).toBe(403);
      expect(await countTickets()).toBe(ticketsBefore);
    });
  });

  describe('opening a site through the hub', () => {
    const WATCHER = 'watcher@example.com';
    let watcherId: string;
    const owner: CookieJar = new Map();
    const watcher: CookieJar = new Map();
    const openSockets: Socket[] = [];

    beforeAll(async () => {
      const sites = app.get(SitesService);
      for (const [slug, displayName] of [
        ['north-greenhouse', 'North greenhouse'],
        ['south-greenhouse', 'South greenhouse'],
      ]) {
        await sites.enter({ slug, displayName, leaderAddress: '127.0.0.1' });
      }
      watcherId = (await app.get(PeopleService).invite(WATCHER, null)).id;
      await signIn(OWNER, owner);
      await signIn(WATCHER, watcher);
    });

    beforeEach(async () => {
      await app
        .get(DataSource)
        .query('DELETE FROM site_grants WHERE person_id = $1', [watcherId]);
      await grantWatcher('north-greenhouse');
      leader.requests.length = 0;
    });

    afterEach(() => {
      for (const socket of openSockets.splice(0)) {
        socket.disconnect();
      }
    });

    async function grantWatcher(slug: string): Promise<void> {
      const granted = await request(`/api/sites/${slug}/grants`, owner, {
        method: 'POST',
        body: JSON.stringify({ email: WATCHER, role: 'viewer' }),
      });
      expect(granted.status).toBe(201);
    }

    async function revokeWatcher(slug: string): Promise<void> {
      const revoked = await request(
        `/api/sites/${slug}/grants/${watcherId}`,
        owner,
        { method: 'DELETE' },
      );
      expect(revoked.status).toBe(HTTP_NO_CONTENT);
    }

    async function issueTicket(
      slug: string,
      jar: CookieJar = watcher,
    ): Promise<HubSiteTicket> {
      const issued = await request(`/api/sites/${slug}/ticket`, jar, {
        method: 'POST',
      });
      expect(issued.status).toBe(201);
      return (await issued.json()) as HubSiteTicket;
    }

    function enter(host: string, ticket: string): Promise<SiteAnswer> {
      return requestSite(port, host, {
        path: `/.hub/enter?ticket=${encodeURIComponent(ticket)}`,
      });
    }

    function readSiteCookie(answer: SiteAnswer): string | undefined {
      const header = (answer.headers['set-cookie'] ?? []).find((cookie) =>
        cookie.startsWith(`${SITE_COOKIE}=`),
      );
      return header?.split(';')[0];
    }

    async function enterNorth(): Promise<string> {
      const { ticket } = await issueTicket('north-greenhouse');
      const cookie = readSiteCookie(await enter(NORTH_HOST, ticket));
      if (!cookie) {
        throw new Error('No site cookie was set');
      }
      return cookie;
    }

    function expectRefusedHandOff(answer: SiteAnswer): void {
      expect(answer.status).toBe(HTTP_FOUND);
      expect(answer.headers.location).toBe(
        new URL('/refused?reason=site-link', origin).href,
      );
      expect(readSiteCookie(answer)).toBeUndefined();
    }

    function connectWebSocket(host: string, cookie: string): Socket {
      const socket = connectSiteWebSocket(port, host, cookie);
      openSockets.push(socket);
      return socket;
    }

    it("sends the person to the site's own address, where the ticket becomes a host-only cookie and a redirect to the dashboard", async () => {
      const { ticket, enterUrl } = await issueTicket('north-greenhouse');
      expect(enterUrl).toBe(
        `http://${NORTH_HOST}:${port}/.hub/enter?ticket=${ticket}`,
      );
      const entered = await enter(NORTH_HOST, ticket);
      expect(entered.status).toBe(HTTP_FOUND);
      expect(entered.headers.location).toBe('/');
      expect(entered.headers['cache-control']).toBe('no-store');
      const setCookie = (entered.headers['set-cookie'] ?? []).join();
      expect(setCookie).toMatch(
        /^__Host-hub_site=[^;]+; Max-Age=43200; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax$/,
      );
      expect(setCookie).not.toMatch(/Domain=/i);

      const cookie = readSiteCookie(entered) ?? '';
      const dashboard = await requestSite(port, NORTH_HOST, {
        path: '/api/nodes',
        headers: { cookie },
      });
      expect(dashboard.status).toBe(200);
      expect(leader.requests.map(({ path }) => path)).toEqual(['/api/nodes']);
    });

    it("tells the site's dashboard where it is, naming only the person's other live grants, and the leader hears nothing", async () => {
      const cookie = await enterNorth();
      const askContext = () =>
        requestSite(port, NORTH_HOST, {
          path: '/.hub/context',
          headers: { cookie },
        });
      const alone = await askContext();
      expect(alone.status).toBe(200);
      expect(JSON.parse(alone.body)).toEqual({
        site: { slug: 'north-greenhouse', displayName: 'North greenhouse' },
        allSitesAddress: new URL('/sites', origin).href,
        otherSites: [],
      });

      await grantWatcher('south-greenhouse');
      expect(JSON.parse((await askContext()).body).otherSites).toEqual([
        {
          slug: 'south-greenhouse',
          displayName: 'South greenhouse',
          openAddress: new URL('/sites/south-greenhouse/open', origin).href,
        },
      ]);

      await revokeWatcher('north-greenhouse');
      const revoked = await askContext();
      expect(revoked.status).toBe(403);
      expect(revoked.body).not.toContain('south-greenhouse');
      expect(leader.requests).toEqual([]);
    });

    it('answers a change with 403 from the hub, and the leader hears nothing', async () => {
      const cookie = await enterNorth();
      const change = await requestSite(port, NORTH_HOST, {
        method: 'POST',
        path: '/api/devices/1/on',
        headers: { cookie },
      });
      expect(change.status).toBe(403);
      expect(JSON.parse(change.body)).toMatchObject({
        code: ApiErrorCode.ViewerReadOnly,
      });
      expect(leader.requests).toEqual([]);
    });

    it('refuses a ticket that is reused, for another site, unknown or expired', async () => {
      const { ticket } = await issueTicket('north-greenhouse');
      expect((await enter(NORTH_HOST, ticket)).status).toBe(HTTP_FOUND);
      expectRefusedHandOff(await enter(NORTH_HOST, ticket));

      const forNorth = await issueTicket('north-greenhouse');
      expectRefusedHandOff(await enter(SOUTH_HOST, forNorth.ticket));
      expectRefusedHandOff(await enter(NORTH_HOST, 'made-up'));

      const expiredTicket = 'an-expired-ticket-for-the-api-spec';
      await app.get(DataSource).query(
        `INSERT INTO site_tickets (token_hash, person_id, session_id, site_slug, expires_at)
           SELECT $1, person_id, session_id, 'north-greenhouse', now() - interval '1 second'
           FROM site_tickets WHERE person_id = $2 LIMIT 1`,
        [hashSecretToken(expiredTicket), watcherId],
      );
      expectRefusedHandOff(await enter(NORTH_HOST, expiredTicket));
      expect(leader.requests).toEqual([]);
    });

    it('re-checks the grant when the ticket is redeemed, and refuses one whose grant has gone', async () => {
      const { ticket } = await issueTicket('north-greenhouse');
      await app
        .get(DataSource)
        .query('DELETE FROM site_grants WHERE person_id = $1', [watcherId]);
      expectRefusedHandOff(await enter(NORTH_HOST, ticket));
      const revokedAfterIssue = await (async () => {
        await grantWatcher('north-greenhouse');
        const issued = await issueTicket('north-greenhouse');
        await revokeWatcher('north-greenhouse');
        return issued.ticket;
      })();
      expectRefusedHandOff(await enter(NORTH_HOST, revokedAfterIssue));
    });

    it('waits for a revoke in flight when a ticket is redeemed, then refuses it', async () => {
      const { ticket } = await issueTicket('north-greenhouse');
      const revokeInFlight = app.get(DataSource).createQueryRunner();
      await revokeInFlight.startTransaction();
      await revokeInFlight.query(
        'DELETE FROM site_grants WHERE person_id = $1',
        [watcherId],
      );
      const enteredDuringRevoke = enter(NORTH_HOST, ticket);
      await new Promise((resolve) => setTimeout(resolve, REVOKE_IN_FLIGHT_MS));
      await revokeInFlight.commitTransaction();
      await revokeInFlight.release();
      expectRefusedHandOff(await enteredDuringRevoke);
    });

    it('refuses a cookie from one site at another, and a person with no cookie, without asking either leader', async () => {
      await grantWatcher('south-greenhouse');
      const northCookie = await enterNorth();
      const crossed = await requestSite(port, SOUTH_HOST, {
        path: '/api/nodes',
        headers: { cookie: northCookie },
      });
      expect(crossed.status).toBe(403);
      expect(JSON.parse(crossed.body)).toMatchObject({
        code: ApiErrorCode.SiteAccessDenied,
      });
      const page = await requestSite(port, NORTH_HOST, {
        path: '/',
        headers: { accept: 'text/html' },
      });
      expect(page.status).toBe(HTTP_FOUND);
      expect(page.headers.location).toBe(
        new URL('/refused?reason=site-access', origin).href,
      );
      expect(leader.requests).toEqual([]);
    });

    it('carries the dashboard socket over WebSocket and polling, and the revoke closes both at once', async () => {
      const cookie = await enterNorth();
      const socket = connectWebSocket(NORTH_HOST, cookie);
      await expect(
        waitForEvent(socket, REALTIME_EVENTS.readingLatest),
      ).resolves.toMatchObject({ sensorId: 'scd4x' });
      const polling = await openPollingSession(port, NORTH_HOST, cookie);
      expect((await polling.poll()).status).toBe(200);

      const disconnected = waitForEvent(socket, 'disconnect');
      await revokeWatcher('north-greenhouse');
      await disconnected;
      expect((await polling.poll()).status).toBe(403);
      const page = await requestSite(port, NORTH_HOST, {
        path: '/',
        headers: { cookie, accept: 'text/html' },
      });
      expect(page.headers.location).toBe(
        new URL('/refused?reason=site-access', origin).href,
      );
    });

    it("closes the site's socket when the person's hub session ends", async () => {
      const ownJar: CookieJar = new Map();
      await signIn(WATCHER, ownJar);
      const { ticket } = await issueTicket('north-greenhouse', ownJar);
      const cookie = readSiteCookie(await enter(NORTH_HOST, ticket)) ?? '';
      const socket = connectWebSocket(NORTH_HOST, cookie);
      await waitForEvent(socket, 'connect');
      const disconnected = waitForEvent(socket, 'disconnect');
      expect(
        (await request('/api/auth/sign-out', ownJar, { method: 'POST' }))
          .status,
      ).toBe(HTTP_NO_CONTENT);
      await disconnected;
      const after = await requestSite(port, NORTH_HOST, {
        path: '/api/nodes',
        headers: { cookie },
      });
      expect(after.status).toBe(403);
    });

    it('lets Caddy get a certificate only for a subdomain that is an entered site', async () => {
      const ask = (domain: string) =>
        request(`/internal/tls-allowed?domain=${encodeURIComponent(domain)}`);
      expect((await ask(NORTH_HOST)).status).toBe(200);
      for (const domain of [
        'nowhere.localhost',
        'localhost',
        'a.north-greenhouse.localhost',
        '',
      ]) {
        expect((await ask(domain)).status).toBe(404);
      }
      const unknown = await requestSite(port, 'nowhere.localhost', {
        path: '/',
      });
      expect(unknown.status).toBe(404);
      expect(leader.requests).toEqual([]);
    });

    it('shows the owner which sites they can open, and opens none without a grant of their own', async () => {
      const sites = (await (
        await request('/api/sites', owner)
      ).json()) as HubSite[];
      expect(
        sites.find((site) => site.slug === 'north-greenhouse'),
      ).toMatchObject({ hasViewerGrant: false });
      const refused = await request(
        '/api/sites/north-greenhouse/ticket',
        owner,
        {
          method: 'POST',
        },
      );
      expect(refused.status).toBe(403);
      const watcherSites = (await (
        await request('/api/sites', watcher)
      ).json()) as HubSite[];
      expect(watcherSites).toMatchObject([
        {
          slug: 'north-greenhouse',
          displayName: 'North greenhouse',
          hasViewerGrant: true,
        },
      ]);
    });

    it("reads each leader's health into the sites list, asking the leader nothing else", async () => {
      await app.get(SiteHealthService).refreshAll();
      const [north] = (await (
        await request('/api/sites', watcher)
      ).json()) as HubSite[];
      expect(north.status).toMatchObject({
        reach: 'reachable',
        productVersion: '0.4.0',
        hubContract: '1.1',
        availableRelease: null,
        reportsRelease: true,
      });
      expect(
        leader.requests.map(({ method, path }) => `${method} ${path}`),
      ).toEqual(['GET /api/health', 'GET /api/health']);
      const owners = (await (
        await request('/api/sites', owner)
      ).json()) as HubSite[];
      expect(owners.find((site) => site.slug === 'taldain')?.status.reach).toBe(
        'unreachable',
      );
    });

    describe('when the site is removed from a shell', () => {
      const RETIRED = 'retired-greenhouse';

      beforeEach(async () => {
        await enterRetired();
        await grantWatcher(RETIRED);
      });

      afterEach(async () => {
        await app
          .get(DataSource)
          .query('DELETE FROM sites WHERE slug = $1', [RETIRED]);
      });

      function enterRetired(): Promise<unknown> {
        return app.get(SitesService).enter({
          slug: RETIRED,
          displayName: 'Retired greenhouse',
          leaderAddress: '127.0.0.1',
        });
      }

      // Its own application, as the shell command's process has, so nothing it announces reaches the serving hub.
      async function removeFromShell(slug: string): Promise<RemovedSite> {
        const shell = await NestFactory.createApplicationContext(AppModule, {
          logger: false,
        });
        try {
          return await shell.get(SitesService).remove(slug);
        } finally {
          await shell.close();
        }
      }

      async function openSite(slug: string, host: string): Promise<string> {
        const { ticket } = await issueTicket(slug);
        const cookie = readSiteCookie(await enter(host, ticket));
        if (!cookie) {
          throw new Error(`No site cookie was set for ${slug}`);
        }
        return cookie;
      }

      function readNodes(host: string, cookie: string): Promise<SiteAnswer> {
        return requestSite(port, host, {
          path: '/api/nodes',
          headers: { cookie },
        });
      }

      async function countRowsAbout(table: string): Promise<number> {
        const [{ count }] = (await app.get(DataSource).query(
          `SELECT count(*)::int AS count FROM ${table}
             WHERE site_id NOT IN (SELECT id FROM sites)`,
        )) as { count: number }[];
        return count;
      }

      async function listOwnerSites(): Promise<HubSite[]> {
        return (await (await request('/api/sites', owner)).json()) as HubSite[];
      }

      it('lets nobody reach its leader: not with an old cookie, an unused ticket or a new one', async () => {
        const oldCookie = await openSite(RETIRED, RETIRED_HOST);
        const unused = await issueTicket(RETIRED);
        expect((await readNodes(RETIRED_HOST, oldCookie)).status).toBe(200);
        leader.requests.length = 0;

        expect(await removeFromShell(RETIRED)).toEqual({
          site: {
            slug: RETIRED,
            displayName: 'Retired greenhouse',
            leaderAddress: '127.0.0.1',
          },
          formerViewerEmails: [WATCHER],
        });

        const refused = await readNodes(RETIRED_HOST, oldCookie);
        expect(refused.status).toBe(404);
        expect(JSON.parse(refused.body)).toMatchObject({
          code: ApiErrorCode.NotFound,
        });
        expect((await enter(RETIRED_HOST, unused.ticket)).status).toBe(404);
        const asked = await request(`/api/sites/${RETIRED}/ticket`, watcher, {
          method: 'POST',
        });
        expect(asked.status).toBe(404);
        const certificate = await request(
          `/internal/tls-allowed?domain=${RETIRED_HOST}`,
        );
        expect(certificate.status).toBe(404);
        expect(leader.requests).toEqual([]);
      });

      it('closes a dashboard left open on it at the next sweep, and leaves another site open', async () => {
        const retiredSocket = connectWebSocket(
          RETIRED_HOST,
          await openSite(RETIRED, RETIRED_HOST),
        );
        const northSocket = connectWebSocket(NORTH_HOST, await enterNorth());
        await waitForEvent(retiredSocket, REALTIME_EVENTS.readingLatest);
        await waitForEvent(northSocket, REALTIME_EVENTS.readingLatest);
        await removeFromShell(RETIRED);
        const disconnected = waitForEvent(retiredSocket, 'disconnect');
        await app.get(SiteConnectionsService).sweep();
        await disconnected;
        await waitForEvent(northSocket, REALTIME_EVENTS.readingLatest);
        expect(northSocket.connected).toBe(true);
      });

      it('leaves no grant, history, ticket or health behind, and its contract is no longer listed', async () => {
        await issueTicket(RETIRED);
        await app.get(SiteHealthService).refreshAll();
        const before = await listOwnerSites();
        expect(
          before.find((site) => site.slug === RETIRED)?.status.hubContract,
        ).toBe('1.1');
        await removeFromShell(RETIRED);
        for (const table of [
          'site_grants',
          'site_grant_events',
          'site_health',
        ]) {
          expect(await countRowsAbout(table)).toBe(0);
        }
        const tickets: unknown[] = await app
          .get(DataSource)
          .query('SELECT id FROM site_tickets WHERE site_slug = $1', [RETIRED]);
        expect(tickets).toEqual([]);
        expect(await listOwnerSites()).toEqual(
          before.filter((site) => site.slug !== RETIRED),
        );
        leader.requests.length = 0;
        await app.get(SiteHealthService).refreshAll();
        expect(leader.requests).toHaveLength(2);
      });

      it('brings no old access back when the same name is entered again', async () => {
        const oldCookie = await openSite(RETIRED, RETIRED_HOST);
        const { ticket } = await issueTicket(RETIRED);
        await removeFromShell(RETIRED);
        await enterRetired();
        leader.requests.length = 0;
        expect((await readNodes(RETIRED_HOST, oldCookie)).status).toBe(403);
        expectRefusedHandOff(await enter(RETIRED_HOST, ticket));
        const asked = await request(`/api/sites/${RETIRED}/ticket`, watcher, {
          method: 'POST',
        });
        expect(asked.status).toBe(403);
        expect(leader.requests).toEqual([]);
      });

      it('says no site has that name when asked again, and changes nothing', async () => {
        await removeFromShell(RETIRED);
        const before = await listOwnerSites();
        for (const slug of [RETIRED, 'nowhere']) {
          await expect(removeFromShell(slug)).rejects.toThrow(
            `No site is called ${slug}`,
          );
        }
        expect(await listOwnerSites()).toEqual(before);
      });

      it('waits for a grant in flight, then ends that one too', async () => {
        await revokeWatcher(RETIRED);
        const grantInFlight = app.get(DataSource).createQueryRunner();
        await grantInFlight.startTransaction();
        await grantInFlight.query(
          `INSERT INTO site_grants (site_id, person_id, role)
             SELECT id, $1, 'viewer' FROM sites WHERE slug = $2`,
          [watcherId, RETIRED],
        );
        const removal = removeFromShell(RETIRED);
        await new Promise((resolve) => setTimeout(resolve, GRANT_IN_FLIGHT_MS));
        await grantInFlight.commitTransaction();
        await grantInFlight.release();
        expect((await removal).formerViewerEmails).toEqual([WATCHER]);
        expect(await countRowsAbout('site_grants')).toBe(0);
      });

      it('answers a grant that waited for the removal with 404', async () => {
        const removalInFlight = app.get(DataSource).createQueryRunner();
        await revokeWatcher(RETIRED);
        await removalInFlight.startTransaction();
        await removalInFlight.query('DELETE FROM sites WHERE slug = $1', [
          RETIRED,
        ]);
        const granting = request(`/api/sites/${RETIRED}/grants`, owner, {
          method: 'POST',
          body: JSON.stringify({ email: WATCHER, role: 'viewer' }),
        });
        await new Promise((resolve) => setTimeout(resolve, GRANT_IN_FLIGHT_MS));
        await removalInFlight.commitTransaction();
        await removalInFlight.release();
        expect((await granting).status).toBe(404);
      });
    });

    it('pushes the signed-in watcher their sites over the sites feed, and only from the hub’s own pages', async () => {
      const feedSocket = (originHeader: string): Socket => {
        const socket = io(origin.origin, {
          path: HUB_LIVE_SOCKET_PATH,
          transports: ['websocket'],
          extraHeaders: {
            origin: originHeader,
            cookie: `${ACCESS_COOKIE}=${watcher.get(ACCESS_COOKIE) ?? ''}`,
          },
          reconnection: false,
          forceNew: true,
        });
        openSockets.push(socket);
        return socket;
      };
      const pushed = (await waitForEvent(
        feedSocket(origin.origin),
        HUB_LIVE_EVENTS.sites,
      )) as HubSite[];
      expect(pushed.map((site) => site.slug)).toEqual(['north-greenhouse']);
      const fromSite = feedSocket(`http://${NORTH_HOST}:${port}`);
      await expect(
        waitForEvent(fromSite, 'connect_error'),
      ).resolves.toBeDefined();
    });
  });

  describe('upgrading the hub itself', () => {
    const LOOKER = 'looker@example.com';
    const owner: CookieJar = new Map();
    const looker: CookieJar = new Map();
    const openSockets: Socket[] = [];

    beforeAll(async () => {
      await app
        .get(DataSource)
        .query("DELETE FROM sites WHERE slug <> 'north-greenhouse'");
      await app.get(PeopleService).invite(LOOKER, null);
      await signIn(OWNER, owner);
      await signIn(LOOKER, looker);
    });

    beforeEach(async () => {
      leader.changeHealth({ reportedFields: 'hub-contract-and-release' });
      await app.get(SiteHealthService).refreshAll();
      await app.get(HubSystemService).refresh();
    });

    afterEach(() => {
      rmSync(requestFile(), { force: true });
      openSockets.splice(0).forEach((socket) => socket.disconnect());
    });

    const requestFile = (): string => join(nuwaFolder, NUWA_REQUEST_FILE);

    function pressUpgrade(
      jar: CookieJar,
      init: RequestInit = {},
    ): Promise<Response> {
      return request('/api/system/upgrade', jar, {
        method: 'POST',
        body: JSON.stringify({ release: OFFERED_RELEASE }),
        ...init,
      });
    }

    function pressCheckAgain(
      jar: CookieJar,
      init: RequestInit = {},
    ): Promise<Response> {
      return request('/api/system/check-sites', jar, {
        method: 'POST',
        body: '{}',
        ...init,
      });
    }

    async function letRequestGoUntaken(): Promise<void> {
      const longAgo = new Date(Date.now() - 2 * TAKEN_BACK_AFTER_MILLISECONDS);
      utimesSync(requestFile(), longAgo, longAgo);
      await vi.waitFor(async () => {
        await app.get(HubSystemService).refresh();
        expect(existsSync(requestFile())).toBe(false);
      });
    }

    function openFeed(jar: CookieJar): Socket {
      const socket = io(origin.origin, {
        path: HUB_LIVE_SOCKET_PATH,
        transports: ['websocket'],
        extraHeaders: {
          origin: origin.origin,
          cookie: `${ACCESS_COOKIE}=${jar.get(ACCESS_COOKIE) ?? ''}`,
        },
        reconnection: false,
        forceNew: true,
      });
      openSockets.push(socket);
      return socket;
    }

    it('answers nobody but the owner, on any of its paths, and leaves no request', async () => {
      const readsBefore = leader.requests.length;
      for (const [jar, status] of [
        [new Map(), 401],
        [looker, 403],
      ] as [CookieJar, number][]) {
        const answers = await Promise.all([
          request('/api/system/release', jar),
          pressUpgrade(jar),
          request('/api/system/sync-now', jar, { method: 'POST', body: '{}' }),
          pressCheckAgain(jar),
        ]);
        expect(answers.map((answer) => answer.status)).toEqual([
          status,
          status,
          status,
          status,
        ]);
      }
      expect(existsSync(requestFile())).toBe(false);
      expect(leader.requests).toHaveLength(readsBefore);
    });

    it.each([
      ['another site', { origin: 'https://example.com' }],
      ['a site’s subdomain', { origin: `http://${NORTH_HOST}` }],
    ])('refuses the owner’s own press from %s', async (_case, headers) => {
      const readsBefore = leader.requests.length;
      for (const press of [pressUpgrade, pressCheckAgain]) {
        const refused = await press(owner, { headers });
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({
          code: ApiErrorCode.ForeignOrigin,
        });
      }
      expect(leader.requests).toHaveLength(readsBefore);
      expect(existsSync(requestFile())).toBe(false);
    });

    it('tells the owner what is offered, live and on request, and a viewer nothing', async () => {
      const lookerFeed = openFeed(looker);
      const heard: string[] = [];
      lookerFeed.onAny((event: string) => heard.push(event));
      await waitForEvent(lookerFeed, HUB_LIVE_EVENTS.sites);

      const pushed = await waitForEvent(
        openFeed(owner),
        HUB_LIVE_EVENTS.system,
      );
      const asked = (await (
        await request('/api/system/release', owner)
      ).json()) as HubSystemStatus;
      expect(pushed).toEqual(asked);
      expect(asked).toMatchObject({
        upgrader: 'nuwa',
        blockers: [],
        release: {
          runningVersion: RUNNING_RELEASE,
          available: { version: OFFERED_RELEASE },
          isNewerAvailable: true,
        },
      });
      expect(heard).toEqual([HUB_LIVE_EVENTS.sites]);
    });

    it('asks each site again at the press, and refuses one that moved back since the last read', async () => {
      leader.changeHealth({ reportedFields: 'none' });
      const refused = await pressUpgrade(owner);

      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({
        code: ApiErrorCode.UpgradeBlockedBySites,
        message:
          '0.6.0 drops hub contract 1.0, and North greenhouse still reports 1.0: upgrade North greenhouse first.',
      });
      expect(existsSync(requestFile())).toBe(false);
    });

    it('refuses while a site is down at the press, and goes ahead when only one answer was lost', async () => {
      const { port: leaderPort } = leader;
      await leader.stop();
      const refused = await pressUpgrade(owner);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({
        code: ApiErrorCode.UpgradeBlockedBySites,
        message:
          'The hub cannot reach North greenhouse, so it cannot tell whether 0.6.0 still serves it: bring North greenhouse back first.',
      });
      expect(existsSync(requestFile())).toBe(false);

      leader = await startFakeLeader({
        port: leaderPort,
        readingIntervalMs: READING_INTERVAL_MS,
      });
      await app.get(SiteHealthService).refreshAll();
      leader.dropNextHealthRead();
      expect((await pressUpgrade(owner)).status).toBe(202);
      expect(existsSync(requestFile())).toBe(true);
      await letRequestGoUntaken();
    });

    it('checks the sites again for the owner, however often they press, asking each site once', async () => {
      leader.changeHealth({ reportedFields: 'none' });
      await app.get(SiteHealthService).refreshAll();
      await app.get(HubSystemService).refresh();
      const readStatus = async (): Promise<HubSystemStatus> =>
        (await (
          await request('/api/system/release', owner)
        ).json()) as HubSystemStatus;
      const before = await readStatus();
      expect(before.blockers).toHaveLength(1);
      expect(before.siteCheck?.checkedAt).toEqual(expect.any(String));

      leader.changeHealth({ reportedFields: 'hub-contract-and-release' });
      const readsBefore = leader.requests.length;
      const burst = await Promise.all(
        Array.from({ length: 5 }, () => pressCheckAgain(owner)),
      );
      const after = await readStatus();
      const tooSoon = await pressCheckAgain(owner);

      expect([...burst, tooSoon].map((answer) => answer.status)).toEqual(
        Array.from({ length: 6 }, () => 202),
      );
      expect(after).toMatchObject({ blockers: [], siteCheck: null });
      const reads = leader.requests.slice(readsBefore);
      expect(reads.map(({ method, path }) => `${method} ${path}`)).toEqual([
        'GET /api/health',
      ]);
      expect(Object.keys(reads[0].headers).sort()).toEqual([
        'accept',
        'connection',
        'host',
      ]);
    });

    it('takes only the release it offers', async () => {
      const other = await pressUpgrade(owner, {
        body: JSON.stringify({ release: '0.7.0' }),
      });
      const forged = await pressUpgrade(owner, {
        body: JSON.stringify({ release: '0.6.0\nv0.1.0' }),
      });

      expect(other.status).toBe(409);
      expect(await other.json()).toMatchObject({
        code: ApiErrorCode.UpgradeNotOffered,
      });
      expect(forged.status).toBe(400);
      expect(existsSync(requestFile())).toBe(false);
    });

    it('takes a request the host never took back, tells the owner, and takes the next press', async () => {
      expect((await pressUpgrade(owner)).status).toBe(202);
      await letRequestGoUntaken();
      const status = await request('/api/system/release', owner);
      expect(await status.json()).toMatchObject({
        release: {
          pendingUpgrade: null,
          lastUpgrade: {
            state: 'failed',
            release: OFFERED_RELEASE,
            reason: expect.stringContaining('the hub took it back'),
          },
        },
      });
      expect((await pressUpgrade(owner)).status).toBe(202);
      expect(readFileSync(requestFile(), 'utf8')).toBe('v0.6.0\n');
      await letRequestGoUntaken();
    });

    it('leaves the offered release’s tag for the host, once, and reports how it went', async () => {
      const [first, second] = await Promise.all([
        pressUpgrade(owner),
        pressUpgrade(owner),
      ]);
      expect([first.status, second.status].sort()).toEqual([202, 409]);
      expect(readFileSync(requestFile(), 'utf8')).toBe('v0.6.0\n');

      rmSync(requestFile());
      writeFileSync(
        join(nuwaFolder, 'status.json'),
        JSON.stringify({
          requested: 'v0.6.0',
          previous: 'v0.5.0',
          state: 'rolled-back',
          reason: 'The release never became healthy. v0.5.0 is serving again.',
          updatedAt: new Date().toISOString(),
        }),
      );
      const feed = openFeed(owner);
      await waitForEvent(feed, HUB_LIVE_EVENTS.system);
      const pushed = waitForEvent(feed, HUB_LIVE_EVENTS.system);
      await app.get(HubSystemService).refresh();
      expect(await pushed).toMatchObject({
        release: { lastUpgrade: { state: 'rolled-back', release: '0.6.0' } },
      });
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

function storeCookies(response: Response, jar: CookieJar): void {
  for (const header of response.headers.getSetCookie()) {
    const [pair, ...attributes] = header.split(';');
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    const isCleared = attributes.some((attribute) =>
      /expires=Thu, 01 Jan 1970/i.test(attribute),
    );
    if (isCleared || value === '') {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}
