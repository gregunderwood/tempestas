import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ApiErrorCode } from '@tempestas/domain';
import { DataSource, type EntityManager } from 'typeorm';
import type { PersonEntity } from '../people/models';
import { SiteTicketsService } from '../tickets/site-tickets.service';
import { siteNotFound } from './grants.service';
import { SiteEntity, SiteGrantEntity } from './models';
import { SitesService } from './sites.service';

/** The only way to a site's ticket: a live grant for this person on this one site, the owner included. */
@Injectable()
export class SiteHandOffService {
  constructor(
    private readonly sites: SitesService,
    private readonly tickets: SiteTicketsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async issueTicket(person: PersonEntity, slug: string): Promise<string> {
    const site = await this.sites.findBySlug(slug);
    if (!site) {
      throw siteNotFound(slug);
    }
    return this.dataSource.transaction(async (manager) => {
      if (!(await lockLiveGrant(manager, site, person))) {
        throw siteAccessDenied(site);
      }
      return this.tickets.issue(person.id, site.slug, manager);
    });
  }
}

// FOR SHARE makes a revoke at the same moment wait for this ticket, so its clean-up deletes it.
function lockLiveGrant(
  manager: EntityManager,
  site: SiteEntity,
  person: PersonEntity,
): Promise<SiteGrantEntity | null> {
  return manager.getRepository(SiteGrantEntity).findOne({
    where: { siteId: site.id, personId: person.id },
    lock: { mode: 'pessimistic_read' },
  });
}

function siteAccessDenied(site: SiteEntity): ForbiddenException {
  return new ForbiddenException({
    code: ApiErrorCode.SiteAccessDenied,
    message: `You have not been given access to ${site.displayName}`,
  });
}
