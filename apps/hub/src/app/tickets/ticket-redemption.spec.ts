import type { SiteTicketEntity } from './models';
import { decideRedemption } from './ticket-redemption';

const NOW = new Date('2026-12-08T18:00:00.000Z');
const SOON = new Date('2026-12-08T18:00:30.000Z');

function buildTicket(
  overrides: Partial<SiteTicketEntity> = {},
): SiteTicketEntity {
  return {
    id: 'ticket-1',
    tokenHash: 'hash',
    personId: 'person-1',
    sessionId: 'session-1',
    siteSlug: 'taldain',
    expiresAt: SOON,
    redeemedAt: null,
    ...overrides,
  };
}

describe('decideRedemption', () => {
  it('redeems a fresh ticket at the site it was issued for', () => {
    expect(decideRedemption(buildTicket(), 'taldain', NOW)).toBe('redeemable');
  });

  it.each([
    ['unknown', null, NOW],
    ['already-redeemed', buildTicket({ redeemedAt: NOW }), NOW],
    ['expired', buildTicket(), SOON],
  ] as const)('refuses a ticket that is %s', (reason, ticket, now) => {
    expect(decideRedemption(ticket, 'taldain', now)).toBe(reason);
  });

  it('refuses a ticket presented at another site', () => {
    expect(decideRedemption(buildTicket(), 'elantris', NOW)).toBe('other-site');
  });
});
