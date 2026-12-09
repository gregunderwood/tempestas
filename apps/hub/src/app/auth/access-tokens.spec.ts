import { issueAccessToken, readSessionIdFrom } from './access-tokens';

const KEY = Buffer.from('a-session-key-for-specs-that-is-long-enough');
const OTHER_KEY = Buffer.from('another-session-key-that-is-also-long-enough');
const NOW = new Date('2026-12-08T18:00:00.000Z');
const LATER = new Date('2026-12-08T18:15:00.000Z');

describe('access tokens', () => {
  const token = issueAccessToken('session-1', LATER, { key: KEY });

  it('names its session until it expires', () => {
    expect(readSessionIdFrom(token, { key: KEY, now: NOW })).toBe('session-1');
    expect(readSessionIdFrom(token, { key: KEY, now: LATER })).toBeNull();
  });

  it('is refused when signed with another key', () => {
    expect(readSessionIdFrom(token, { key: OTHER_KEY, now: NOW })).toBeNull();
  });

  it('is refused when its session or expiry is edited', () => {
    const [, expiresAt, signature] = token.split('.');
    const otherSession = ['session-2', expiresAt, signature].join('.');
    const extended = ['session-1', String(LATER.getTime() * 2), signature].join(
      '.',
    );
    expect(readSessionIdFrom(otherSession, { key: KEY, now: NOW })).toBeNull();
    expect(readSessionIdFrom(extended, { key: KEY, now: NOW })).toBeNull();
  });

  it.each([undefined, '', 'one.two', 'a.b.c.d', 'session-1.123.short'])(
    'is refused when malformed: %s',
    (malformed) => {
      expect(readSessionIdFrom(malformed, { key: KEY, now: NOW })).toBeNull();
    },
  );
});
