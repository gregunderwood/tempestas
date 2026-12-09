import { ForbiddenException, Injectable } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import type { PersonEntity } from '../people/models';
import { SiteTicketsService } from '../tickets/site-tickets.service';
import { GrantsService, siteNotFound } from './grants.service';
import { SitesService } from './sites.service';

/** The only way to a site's ticket: a live grant for this person on this one site, the owner included. */
@Injectable()
export class SiteHandOffService {
  constructor(
    private readonly sites: SitesService,
    private readonly grants: GrantsService,
    private readonly tickets: SiteTicketsService,
  ) {}

  async issueTicket(person: PersonEntity, slug: string): Promise<string> {
    const site = await this.sites.findBySlug(slug);
    if (!site) {
      throw siteNotFound(slug);
    }
    if (!(await this.grants.findLiveGrant(site.id, person.id))) {
      throw new ForbiddenException({
        code: ApiErrorCode.SiteAccessDenied,
        message: `You have not been given access to ${site.displayName}`,
      });
    }
    return this.tickets.issue(person.id, site.slug);
  }
}
