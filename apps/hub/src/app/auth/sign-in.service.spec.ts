import { Logger } from '@nestjs/common';
import {
  type RunningFakeIssuer,
  startFakeOidcIssuer,
} from '../../testing/fake-oidc-issuer';
import { followAuthorization } from '../../testing/follow-authorization';
import {
  buildHubConfig,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { OidcIdentityProvider } from '../identity/oidc-identity-provider';
import { PeopleService } from '../people/people.service';
import { SessionsService } from './sessions.service';
import { SignInAttemptsService } from './sign-in-attempts.service';
import { SignInService } from './sign-in.service';

const CALLBACK_URL = new URL('http://localhost:4300/api/auth/callback');

describe('SignInService, end to end against the fake issuer', () => {
  let issuer: RunningFakeIssuer;
  let tables: HubRepositories;
  let signIn: SignInService;
  let sessions: SessionsService;

  beforeAll(async () => {
    issuer = await startFakeOidcIssuer({
      clientId: 'hub-specs',
      clientSecret: 'hub-specs-secret',
      redirectUris: [CALLBACK_URL.href],
      accounts: [
        {
          email: 'Visitor@Example.com',
          name: 'Vera Visitor',
          isEmailVerified: true,
        },
        {
          email: 'unverified@example.com',
          name: 'Uma',
          isEmailVerified: false,
        },
      ],
    });
  });

  afterAll(() => issuer.stop());

  beforeEach(async () => {
    tables = createHubRepositories();
    const config = buildHubConfig({
      issuerUrl: issuer.issuerUrl,
      callbackUrl: CALLBACK_URL,
    });
    const people = new PeopleService(
      tables.people.asRepository(),
      tables.clock,
    );
    sessions = new SessionsService(
      tables.sessions.asRepository(),
      tables.refreshTokens.asRepository(),
      config,
      tables.clock,
      tables.revocations,
    );
    signIn = new SignInService(
      new SignInAttemptsService(tables.attempts.asRepository(), tables.clock),
      new OidcIdentityProvider(config),
      people,
      sessions,
    );
    await people.invite('visitor@example.com', null);
    await people.invite('unverified@example.com', null);
  });

  async function signInAs(
    email: string,
    stateFromCookie?: (state: string) => string,
  ) {
    const started = await signIn.start();
    const callbackUrl = await followAuthorization(
      started.authorizationUrl,
      email,
    );
    return signIn.complete({
      callbackUrl,
      stateFromCookie: stateFromCookie
        ? stateFromCookie(started.state)
        : started.state,
      userAgent: 'Chrome',
    });
  }

  it('signs in an invited person, whatever case the provider uses, and records it', async () => {
    const outcome = await signInAs('Visitor@Example.com');
    expect(outcome.kind).toBe('signed-in');
    const person = tables.people.rows.find(
      (row) => row.email === 'visitor@example.com',
    );
    expect(person).toMatchObject({ displayName: 'Vera Visitor' });
    expect(person?.firstSignedInAt).not.toBeNull();
    if (outcome.kind === 'signed-in') {
      expect(await sessions.findSignedInPerson(outcome.session.sessionId)).toBe(
        person,
      );
    }
  });

  it('refuses someone who was not invited, and keeps nothing about them', async () => {
    const outcome = await signInAs('stranger@example.com');
    expect(outcome).toEqual({ kind: 'refused', refusal: 'not-invited' });
    expect(tables.people.rows.map((person) => person.email)).not.toContain(
      'stranger@example.com',
    );
    expect(tables.sessions.rows).toHaveLength(0);
  });

  it('refuses an invited email the provider has not verified', async () => {
    expect(await signInAs('unverified@example.com')).toEqual({
      kind: 'refused',
      refusal: 'email-unverified',
    });
    expect(tables.sessions.rows).toHaveLength(0);
  });

  it('refuses another account that now holds an invited address once the first has signed in', async () => {
    expect((await signInAs('visitor@example.com')).kind).toBe('signed-in');
    const person = tables.people.rows.find(
      (row) => row.email === 'visitor@example.com',
    );
    expect(person?.subject).toEqual(expect.any(String));
    if (person) {
      person.subject = 'the-account-that-first-signed-in';
    }
    expect(await signInAs('visitor@example.com')).toEqual({
      kind: 'refused',
      refusal: 'account-mismatch',
    });
  });

  it('logs why a sign-in failed or was refused, and never the email', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await signInAs('stranger@example.com');
    await signInAs('visitor@example.com', () => 'state-from-another-browser');
    const logged = warn.mock.calls.map(([message]) => String(message));
    expect(logged).toEqual([
      'Sign-in refused: not-invited',
      'Sign-in failed: state-mismatch',
    ]);
    expect(logged.join('\n')).not.toContain('@');
    warn.mockRestore();
  });

  it('refuses a reply this browser did not ask for', async () => {
    expect(
      await signInAs('visitor@example.com', () => 'state-from-another-browser'),
    ).toEqual({
      kind: 'failed',
      reason: 'state-mismatch',
    });
    expect(await signInAs('visitor@example.com', () => '')).toMatchObject({
      kind: 'failed',
    });
  });

  it('completes a reply only once', async () => {
    const started = await signIn.start();
    const callbackUrl = await followAuthorization(
      started.authorizationUrl,
      'visitor@example.com',
    );
    const context = {
      callbackUrl,
      stateFromCookie: started.state,
      userAgent: null,
    };
    expect((await signIn.complete(context)).kind).toBe('signed-in');
    expect(await signIn.complete(context)).toEqual({
      kind: 'failed',
      reason: 'unknown-or-expired-attempt',
    });
  });

  it('reports a reply that fails the provider checks as failed, not as an error', async () => {
    const started = await signIn.start();
    const callbackUrl = await followAuthorization(
      started.authorizationUrl,
      'visitor@example.com',
    );
    callbackUrl.searchParams.set('code', 'a-code-the-issuer-never-gave');
    expect(
      await signIn.complete({
        callbackUrl,
        stateFromCookie: started.state,
        userAgent: null,
      }),
    ).toMatchObject({ kind: 'failed' });
  });
});
