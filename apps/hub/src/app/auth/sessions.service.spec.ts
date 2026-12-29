import { Logger, NotFoundException } from '@nestjs/common';
import {
  buildHubConfig,
  buildPerson,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { SessionEndedError, SessionsService } from './sessions.service';
import {
  ACCESS_TOKEN_LIFETIME_MS,
  REFRESH_TOKEN_LIFETIME_MS,
} from './session-lifetimes';

describe('SessionsService', () => {
  let tables: HubRepositories;
  let sessions: SessionsService;

  beforeEach(() => {
    tables = createHubRepositories();
    tables.people.rows.push(buildPerson());
    sessions = new SessionsService(
      tables.sessions.asRepository(),
      tables.refreshTokens.asRepository(),
      buildHubConfig(),
      tables.clock,
      tables.revocations,
    );
  });

  it('starts a session whose access token names the signed-in person', async () => {
    const issued = await sessions.start('person-visitor', 'Firefox');
    const sessionId = sessions.readSessionId(issued.accessToken);
    expect(sessionId).toBe(issued.sessionId);
    expect(await sessions.findSignedInPerson(issued.sessionId)).toMatchObject({
      email: 'visitor@example.com',
    });
  });

  it('stores only a hash of the refresh token', async () => {
    const issued = await sessions.start('person-visitor', null);
    expect(tables.refreshTokens.rows[0].tokenHash).not.toBe(
      issued.refreshToken,
    );
  });

  it('lets the access token lapse after its lifetime', async () => {
    const issued = await sessions.start('person-visitor', null);
    tables.clock.advanceMilliseconds(ACCESS_TOKEN_LIFETIME_MS);
    expect(sessions.readSessionId(issued.accessToken)).toBeNull();
  });

  it('rotates the refresh token, and the old one no longer works', async () => {
    const first = await sessions.start('person-visitor', null);
    tables.clock.advanceMilliseconds(60_000);
    const second = await sessions.refresh(first.refreshToken);
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(tables.sessions.rows[0].lastRefreshedAt).toEqual(tables.clock.now());
    await expect(sessions.refresh(second.refreshToken)).resolves.toBeDefined();
  });

  it('ends the whole session when a used refresh token comes back', async () => {
    const first = await sessions.start('person-visitor', null);
    const second = await sessions.refresh(first.refreshToken);
    await expect(sessions.refresh(first.refreshToken)).rejects.toThrow(
      new SessionEndedError('token-reused'),
    );
    await expect(sessions.refresh(second.refreshToken)).rejects.toBeInstanceOf(
      SessionEndedError,
    );
    expect(await sessions.findSignedInPerson(first.sessionId)).toBeNull();
  });

  it('ends the session when it loses the race to use a refresh token', async () => {
    const issued = await sessions.start('person-visitor', null);
    const stored = tables.refreshTokens.rows[0];
    const findOneBy = tables.refreshTokens.findOneBy.bind(tables.refreshTokens);
    vi.spyOn(tables.refreshTokens, 'findOneBy').mockImplementationOnce(
      async (criteria) => {
        const found = await findOneBy(criteria);
        stored.usedAt = tables.clock.now();
        return found ? { ...found } : null;
      },
    );
    await expect(sessions.refresh(issued.refreshToken)).rejects.toThrow(
      new SessionEndedError('token-reused'),
    );
    expect(await sessions.findSignedInPerson(issued.sessionId)).toBeNull();
  });

  it('logs which session a reused refresh token ended, and never the token', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const first = await sessions.start('person-visitor', null);
    await sessions.refresh(first.refreshToken);
    await expect(sessions.refresh(first.refreshToken)).rejects.toThrow(
      SessionEndedError,
    );
    const logged = warn.mock.calls.map(([message]) => String(message));
    expect(logged).toEqual([
      `Refresh token reused; ended session ${first.sessionId}`,
    ]);
    expect(logged.join('\n')).not.toContain(first.refreshToken);
    warn.mockRestore();
  });

  it('refuses a refresh token that is missing, unknown or expired', async () => {
    const issued = await sessions.start('person-visitor', null);
    await expect(sessions.refresh(undefined)).rejects.toBeInstanceOf(
      SessionEndedError,
    );
    await expect(sessions.refresh('not-a-token')).rejects.toBeInstanceOf(
      SessionEndedError,
    );
    tables.clock.advanceMilliseconds(REFRESH_TOKEN_LIFETIME_MS);
    await expect(sessions.refresh(issued.refreshToken)).rejects.toBeInstanceOf(
      SessionEndedError,
    );
  });

  it('finds the session to end by its access token, or by its refresh token once that has lapsed', async () => {
    const issued = await sessions.start('person-visitor', null);
    expect(
      await sessions.findSessionIdToEnd(issued.accessToken, undefined),
    ).toBe(issued.sessionId);
    tables.clock.advanceMilliseconds(ACCESS_TOKEN_LIFETIME_MS);
    expect(
      await sessions.findSessionIdToEnd(
        issued.accessToken,
        issued.refreshToken,
      ),
    ).toBe(issued.sessionId);
    expect(await sessions.findSessionIdToEnd(undefined, undefined)).toBeNull();
  });

  it('finds the session to end by a refresh token that has since been rotated away', async () => {
    const first = await sessions.start('person-visitor', null);
    await sessions.refresh(first.refreshToken);
    tables.clock.advanceMilliseconds(ACCESS_TOKEN_LIFETIME_MS);
    const sessionId = await sessions.findSessionIdToEnd(
      first.accessToken,
      first.refreshToken,
    );
    expect(sessionId).toBe(first.sessionId);
    await sessions.endSession(first.sessionId);
    expect(await sessions.findSignedInPerson(first.sessionId)).toBeNull();
  });

  it('lists live sessions for the owner and revokes one at once', async () => {
    const issued = await sessions.start('person-visitor', 'Firefox');
    const ended = await sessions.start('person-visitor', null);
    await sessions.endSession(ended.sessionId);
    expect(await sessions.listLive()).toEqual([
      expect.objectContaining({
        id: issued.sessionId,
        personEmail: 'visitor@example.com',
        userAgent: 'Firefox',
        lastRefreshedAt: null,
      }),
    ]);
    await sessions.revoke(issued.sessionId);
    expect(await sessions.findSignedInPerson(issued.sessionId)).toBeNull();
    await expect(sessions.revoke(issued.sessionId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('stops listing a session once it can no longer refresh, unless a refresh pushed that out', async () => {
    const abandoned = await sessions.start('person-visitor', 'Firefox');
    const kept = await sessions.start('person-visitor', 'Chrome');
    tables.clock.advanceMilliseconds(REFRESH_TOKEN_LIFETIME_MS / 2);
    await sessions.refresh(kept.refreshToken);
    tables.clock.advanceMilliseconds(REFRESH_TOKEN_LIFETIME_MS / 2);
    expect((await sessions.listLive()).map((session) => session.id)).toEqual([
      kept.sessionId,
    ]);
    expect(await sessions.findSignedInPerson(abandoned.sessionId)).toBeNull();
  });

  it('revokes only a session on the live list', async () => {
    const lapsed = await sessions.start('person-visitor', null);
    tables.clock.advanceMilliseconds(REFRESH_TOKEN_LIFETIME_MS + 1);
    await expect(sessions.revoke(lapsed.sessionId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(sessions.revoke('no-such-session')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('says whether ending a session ended anything', async () => {
    const issued = await sessions.start('person-visitor', null);
    expect(await sessions.endSession(issued.sessionId)).toBe(true);
    expect(await sessions.endSession(issued.sessionId)).toBe(false);
  });

  it('announces each session it ends, once, so the open sockets on a site close with it', async () => {
    const announced: unknown[] = [];
    tables.revocations.subscribe((revocation) => announced.push(revocation));
    const signedOut = await sessions.start('person-visitor', null);
    const revoked = await sessions.start('person-visitor', null);
    await sessions.endSession(signedOut.sessionId);
    await sessions.endSession(signedOut.sessionId);
    await sessions.revoke(revoked.sessionId);
    expect(announced).toEqual([
      { kind: 'session', sessionId: signedOut.sessionId },
      { kind: 'session', sessionId: revoked.sessionId },
    ]);
  });
});
