import { findSiteEntryProblem } from './site-entry';

const TALDAIN = {
  slug: 'taldain',
  displayName: 'Taldain',
  leaderAddress: '100.64.0.50',
};

describe('findSiteEntryProblem', () => {
  it.each([
    '100.64.0.50',
    'fd7a:115c:a1e0::1',
    'taldain',
    'taldain.tail1234.ts.net',
  ])('accepts the leader address %s', (leaderAddress) => {
    expect(findSiteEntryProblem({ ...TALDAIN, leaderAddress })).toBeNull();
  });

  it.each(['', 'http://taldain', 'taldain:7000', 'tal dain', '-taldain'])(
    'refuses the leader address %j',
    (leaderAddress) => {
      expect(findSiteEntryProblem({ ...TALDAIN, leaderAddress })).toBe(
        'leader-address-not-a-host',
      );
    },
  );

  it.each(['', 'Taldain', 'tal_dain', '-taldain', 'taldain-', 'a'.repeat(64)])(
    'refuses the slug %j, which cannot be a subdomain',
    (slug) => {
      expect(findSiteEntryProblem({ ...TALDAIN, slug })).toBe(
        'slug-not-a-dns-label',
      );
    },
  );

  it('refuses an empty display name', () => {
    expect(findSiteEntryProblem({ ...TALDAIN, displayName: ' ' })).toBe(
      'display-name-empty',
    );
  });
});
