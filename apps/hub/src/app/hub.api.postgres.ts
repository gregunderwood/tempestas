import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  ApiErrorCode,
  type HubPerson,
  type HubSessionSummary,
  type HubSite,
  type HubSiteAccess,
  type HubSiteTicket,
} from '@tempestas/domain';
import { DataSource } from 'typeorm';
import { createServer } from 'node:net';
import {
  type RunningFakeIssuer,
  startFakeOidcIssuer,
} from '../testing/fake-oidc-issuer';
import { followAuthorization } from '../testing/follow-authorization';
import { createMigrationDataSource } from '../migrate';
import { createHubDatabase } from '../migrations/round-trip/hub-databases';
import { AppModule } from './app.module';
import { configureHubApp, HUB_APP_OPTIONS } from './hub-app';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './auth/session-cookies';
import { PeopleService } from './people/people.service';
import { SitesService } from './sites/sites.service';

const DATABASE = 'hub_api';
const CLIENT_ID = 'hub-api-specs';
const CLIENT_SECRET = 'hub-api-specs-secret';
const OWNER = 'owner@example.com';
const VISITOR = 'visitor@example.com';
const STRANGER = 'stranger@example.com';
const HTTP_NO_CONTENT = 204;
const HTTP_FOUND = 302;
const REVOKE_IN_FLIGHT_MS = 300;

type CookieJar = Map<string, string>;

describe('the hub API, signed in through the fake issuer', () => {
  let app: NestExpressApplication;
  let issuer: RunningFakeIssuer;
  let origin: URL;

  beforeAll(async () => {
    const readSetting = createHubDatabase(DATABASE);
    const migrations =
      await createMigrationDataSource(readSetting).initialize();
    await migrations.runMigrations();
    await migrations.destroy();

    const port = await findFreePort();
    origin = new URL(`http://127.0.0.1:${port}`);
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
      HUB_OWNER_EMAIL: OWNER,
      HUB_SESSION_KEY: 'a-session-key-for-the-api-spec-that-is-long-enough',
      OIDC_ISSUER_URL: issuer.issuerUrl.href,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
    });
    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app =
      testingModule.createNestApplication<NestExpressApplication>(
        HUB_APP_OPTIONS,
      );
    configureHubApp(app);
    await app.listen(port, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await issuer?.stop();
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
});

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
