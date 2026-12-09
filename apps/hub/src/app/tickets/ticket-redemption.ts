import type { SiteTicketEntity } from './models';

export type TicketRedemption =
  'redeemable' | 'unknown' | 'expired' | 'already-redeemed' | 'other-site';

export function decideRedemption(
  ticket: SiteTicketEntity | null,
  siteSlug: string,
  now: Date,
): TicketRedemption {
  if (!ticket) {
    return 'unknown';
  }
  if (ticket.redeemedAt) {
    return 'already-redeemed';
  }
  if (ticket.expiresAt <= now) {
    return 'expired';
  }
  if (ticket.siteSlug !== siteSlug) {
    return 'other-site';
  }
  return 'redeemable';
}
