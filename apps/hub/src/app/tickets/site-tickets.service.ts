import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, IsNull, LessThan, Repository } from 'typeorm';
import { Clock } from '../common/clock';
import { generateSecretToken, hashSecretToken } from '../common/secret-tokens';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { SiteTicketEntity } from './models';
import { decideRedemption, type TicketRedemption } from './ticket-redemption';

// Only long enough for one redirect from the hub to the site's subdomain.
export const SITE_TICKET_LIFETIME_MS = 30 * MILLISECONDS_PER_SECOND;

/** Who a ticket carries: a person, signed in to the hub in one session. */
export interface TicketHolder {
  personId: string;
  sessionId: string;
}

export type TicketRefusal = Exclude<TicketRedemption, 'redeemable'>;

export type RedeemedTicket =
  | ({ isRedeemed: true } & TicketHolder)
  | { isRedeemed: false; reason: TicketRefusal };

/** Single-use tickets that carry a signed-in person from the hub to one site's subdomain. */
@Injectable()
export class SiteTicketsService {
  constructor(
    @InjectRepository(SiteTicketEntity)
    private readonly tickets: Repository<SiteTicketEntity>,
    private readonly clock: Clock,
  ) {}

  async issue(
    holder: TicketHolder,
    siteSlug: string,
    manager?: EntityManager,
  ): Promise<string> {
    const tickets = this.ticketsWithin(manager);
    const ticket = generateSecretToken();
    await tickets.delete({ expiresAt: LessThan(this.clock.now()) });
    await tickets.insert({
      tokenHash: hashSecretToken(ticket),
      personId: holder.personId,
      sessionId: holder.sessionId,
      siteSlug,
      expiresAt: new Date(this.clock.now().getTime() + SITE_TICKET_LIFETIME_MS),
    });
    return ticket;
  }

  async redeem(
    ticket: string,
    siteSlug: string,
    manager?: EntityManager,
  ): Promise<RedeemedTicket> {
    const tickets = this.ticketsWithin(manager);
    const stored = await tickets.findOneBy({
      tokenHash: hashSecretToken(ticket),
    });
    const redemption = decideRedemption(stored, siteSlug, this.clock.now());
    if (redemption !== 'redeemable' || !stored) {
      return {
        isRedeemed: false,
        reason: redemption === 'redeemable' ? 'unknown' : redemption,
      };
    }
    // Losing this race means the same ticket was presented twice at once.
    const result = await tickets.update(
      { id: stored.id, redeemedAt: IsNull() },
      { redeemedAt: this.clock.now() },
    );
    if (result.affected !== 1) {
      return { isRedeemed: false, reason: 'already-redeemed' };
    }
    return {
      isRedeemed: true,
      personId: stored.personId,
      sessionId: stored.sessionId,
    };
  }

  private ticketsWithin(manager?: EntityManager): Repository<SiteTicketEntity> {
    return manager?.getRepository(SiteTicketEntity) ?? this.tickets;
  }
}
