import type { RefreshTokenEntity, SessionEntity } from './models';
import { decideRefresh } from './refresh-decision';

const NOW = new Date('2026-12-08T18:00:00.000Z');
const EARLIER = new Date('2026-12-08T17:00:00.000Z');
const LATER = new Date('2026-12-09T18:00:00.000Z');

function buildToken(
  overrides: Partial<RefreshTokenEntity> = {},
): RefreshTokenEntity {
  return {
    id: 'token-1',
    sessionId: 'session-1',
    tokenHash: 'hash',
    expiresAt: LATER,
    usedAt: null,
    ...overrides,
  };
}

function buildSession(overrides: Partial<SessionEntity> = {}): SessionEntity {
  return {
    id: 'session-1',
    personId: 'person-1',
    startedAt: EARLIER,
    lastRefreshedAt: null,
    expiresAt: LATER,
    endedAt: null,
    userAgent: null,
    ...overrides,
  };
}

describe('decideRefresh', () => {
  it('rotates an unused, unexpired token of a live session', () => {
    expect(decideRefresh(buildToken(), buildSession(), NOW)).toBe('rotate');
  });

  it('treats a used token coming back as a copy', () => {
    expect(
      decideRefresh(buildToken({ usedAt: EARLIER }), buildSession(), NOW),
    ).toBe('token-reused');
  });

  it.each([
    ['no token', null, buildSession()],
    ['no session', buildToken(), null],
    ['an ended session', buildToken(), buildSession({ endedAt: EARLIER })],
    ['an expired token', buildToken({ expiresAt: NOW }), buildSession()],
  ])('ends the session for %s', (_case, token, session) => {
    expect(decideRefresh(token, session, NOW)).toBe('session-ended');
  });
});
