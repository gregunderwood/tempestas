import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  ApiErrorCode,
  type HubPerson,
  type HubSessionSummary,
} from '@tempestas/domain';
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

const DATABASE = 'hub_api';
const CLIENT_ID = 'hub-api-specs';
const CLIENT_SECRET = 'hub-api-specs-secret';
const OWNER = 'owner@example.com';
const VISITOR = 'visitor@example.com';
const STRANGER = 'stranger@example.com';
const HTTP_NO_CONTENT = 204;
const HTTP_FOUND = 302;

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
