import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiErrorCode, type HubSiteTicket } from '@tempestas/domain';
import { DataSource, type EntityManager } from 'typeorm';
import type { SignedIn } from '../auth/signed-in-request';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import {
  SiteTicketsService,
  type TicketHolder,
  type TicketRefusal,
} from '../tickets/site-tickets.service';
import { siteNotFound } from './grants.service';
import { SiteEntity, SiteGrantEntity } from './models';
import { buildSiteEnterUrl } from './site-address';
import { SitesService } from './sites.service';

export type HandOffRefusal = TicketRefusal | 'no-live-grant';

export type HandOffRedemption =
  | ({ isAdmitted: true } & TicketHolder)
  | { isAdmitted: false; reason: HandOffRefusal };

/** The only way to and through a site's ticket: a live grant for this person on this one site, the owner included. */
@Injectable()
export class SiteHandOffService {
  constructor(
    private readonly sites: SitesService,
    private readonly tickets: SiteTicketsService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
  ) {}

  async issueTicket(signedIn: SignedIn, slug: string): Promise<HubSiteTicket> {
    const site = await this.sites.findBySlug(slug);
    if (!site) {
      throw siteNotFound(slug);
    }
    const holder: TicketHolder = {
      personId: signedIn.person.id,
      sessionId: signedIn.sessionId,
    };
    const ticket = await this.dataSource.transaction(async (manager) => {
      if (!(await lockLiveGrant(manager, site, holder.personId))) {
        throw siteAccessDenied(site);
      }
      return this.tickets.issue(holder, site.slug, manager);
    });
    return {
      ticket,
      enterUrl: buildSiteEnterUrl(site.slug, ticket, this.config.siteOrigin),
    };
  }

  /** Uses the ticket up whatever the outcome, and admits only while the grant it was issued under still holds. */
  redeemTicket(ticket: string, site: SiteEntity): Promise<HandOffRedemption> {
    return this.dataSource.transaction(async (manager) => {
      const redeemed = await this.tickets.redeem(ticket, site.slug, manager);
      if (!redeemed.isRedeemed) {
        return { isAdmitted: false, reason: redeemed.reason };
      }
      if (!(await lockLiveGrant(manager, site, redeemed.personId))) {
        return { isAdmitted: false, reason: 'no-live-grant' };
      }
      return {
        isAdmitted: true,
        personId: redeemed.personId,
        sessionId: redeemed.sessionId,
      };
    });
  }
}

// FOR SHARE makes a revoke at the same moment wait for this transaction, so it either sees the ticket or wins outright.
function lockLiveGrant(
  manager: EntityManager,
  site: SiteEntity,
  personId: string,
): Promise<SiteGrantEntity | null> {
  return manager.getRepository(SiteGrantEntity).findOne({
    where: { siteId: site.id, personId },
    lock: { mode: 'pessimistic_read' },
  });
}

function siteAccessDenied(site: SiteEntity): ForbiddenException {
  return new ForbiddenException({
    code: ApiErrorCode.SiteAccessDenied,
    message: `You have not been given access to ${site.displayName}`,
  });
}
