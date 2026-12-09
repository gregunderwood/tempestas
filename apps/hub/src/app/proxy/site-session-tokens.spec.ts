import { issueAccessToken } from '../auth/access-tokens';
import {
  issueSiteSessionToken,
  readSiteSessionToken,
} from './site-session-tokens';

const KEY = Buffer.from('a-session-key-for-specs-that-is-long-enough');
const NOW = new Date('2026-12-09T12:00:00.000Z');
const LATER = new Date('2026-12-09T18:00:00.000Z');
const CLAIMS = {
  sessionId: '6f1c0a52-3f5e-4c1e-9d2b-1b0a7f3e9c11',
  siteSlug: 'north-greenhouse',
  expiresAt: LATER,
};

describe('site session tokens', () => {
  it('names the hub session and the one site until it expires', () => {
    const token = issueSiteSessionToken(CLAIMS, KEY);
    expect(readSiteSessionToken(token, { key: KEY, now: NOW })).toEqual(CLAIMS);
    expect(readSiteSessionToken(token, { key: KEY, now: LATER })).toBeNull();
  });

  it('refuses a token signed with another key, or changed in any part', () => {
    const token = issueSiteSessionToken(CLAIMS, KEY);
    const otherKey = Buffer.from('another-session-key-that-is-long-enough!!');
    expect(readSiteSessionToken(token, { key: otherKey, now: NOW })).toBeNull();
    const forged = token.replace('north-greenhouse', 'south-greenhouse');
    expect(readSiteSessionToken(forged, { key: KEY, now: NOW })).toBeNull();
  });

  it('never takes a hub access token, or nothing, for a site session', () => {
    const accessToken = issueAccessToken(CLAIMS.sessionId, LATER, { key: KEY });
    expect(
      readSiteSessionToken(accessToken, { key: KEY, now: NOW }),
    ).toBeNull();
    expect(readSiteSessionToken(undefined, { key: KEY, now: NOW })).toBeNull();
    expect(readSiteSessionToken('a.b.c.d', { key: KEY, now: NOW })).toBeNull();
  });
});
