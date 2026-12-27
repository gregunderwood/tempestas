import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  ApiErrorCode,
  type HubManagedSite,
  type HubSite,
} from '@tempestas/domain';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { isUniqueViolation } from '../common/postgres-errors';
import type { PersonEntity } from '../people/models';
import { SiteTicketEntity } from '../tickets/models';
import { toHubManagedSite, toHubSite, toHubSiteStatus } from './hub-site';
import { SiteEntity, SiteGrantEntity, SiteHealthEntity } from './models';
import {
  findSiteEntryProblem,
  type SiteEntry,
  type SiteEntryProblem,
} from './site-entry';
import { siteNotFound } from './site-not-found';

const SITE_ENTRY_PROBLEM_MESSAGES: Record<SiteEntryProblem, string> = {
  'slug-not-a-dns-label':
    'A site slug is lower-case letters, digits and inner hyphens, at most 63 long',
  'display-name-empty': 'A site needs a display name',
  'leader-address-not-a-host':
    "The leader's address is an IP address or host name, with no scheme or port",
};

export type SiteReport = Pick<HubSite, 'displayName' | 'status'>;

export interface RemovedSite {
  site: HubManagedSite;
  formerViewerEmails: string[];
}

@Injectable()
export class SitesService {
  constructor(
    @InjectRepository(SiteEntity)
    private readonly sites: Repository<SiteEntity>,
    @InjectRepository(SiteGrantEntity)
    private readonly grants: Repository<SiteGrantEntity>,
    @InjectRepository(SiteHealthEntity)
    private readonly health: Repository<SiteHealthEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async enter(entry: SiteEntry): Promise<HubManagedSite> {
    const trimmed: SiteEntry = {
      slug: entry.slug.trim(),
      displayName: entry.displayName.trim(),
      leaderAddress: entry.leaderAddress.trim(),
    };
    const problem = findSiteEntryProblem(trimmed);
    if (problem) {
      throw new BadRequestException({
        code: ApiErrorCode.ValidationFailed,
        message: SITE_ENTRY_PROBLEM_MESSAGES[problem],
      });
    }
    if (await this.findBySlug(trimmed.slug)) {
      throw siteAlreadyEntered(trimmed.slug);
    }
    try {
      return toHubManagedSite(
        await this.sites.save(this.sites.create(trimmed)),
      );
    } catch (error) {
      throw isUniqueViolation(error) ? siteAlreadyEntered(trimmed.slug) : error;
    }
  }

  /** Its grants, their history and its health row go with it, by the database's cascade. */
  remove(slug: string): Promise<RemovedSite> {
    return this.dataSource.transaction(async (manager) => {
      const site = await lockSite(manager, slug);
      if (!site) {
        throw siteNotFound(slug);
      }
      const formerViewerEmails = await listViewerEmails(manager, site);
      await manager.getRepository(SiteEntity).delete({ id: site.id });
      await deleteTickets(manager, site);
      return { site: toHubManagedSite(site), formerViewerEmails };
    });
  }

  findBySlug(slug: string): Promise<SiteEntity | null> {
    return this.sites.findOneBy({ slug });
  }

  listAll(): Promise<SiteEntity[]> {
    return this.sites.find({ order: { slug: 'ASC' } });
  }

  async listGrantedSites(personId: string): Promise<SiteEntity[]> {
    const grants = await this.grants.find({
      where: { personId },
      relations: { site: true },
    });
    return grants.flatMap((grant) => (grant.site ? [grant.site] : []));
  }

  /** The owner sees every site, to manage it; anyone else sees only the sites they hold a grant on. Either opens only those. */
  async listVisibleTo(person: PersonEntity): Promise<HubSite[]> {
    const grantedSites = await this.listGrantedSites(person.id);
    const grantedSiteIds = new Set(grantedSites.map((site) => site.id));
    const visibleSites = person.isOwner ? await this.listAll() : grantedSites;
    const healthBySite = await this.mapHealthBySite();
    return visibleSites
      .map((site) =>
        toHubSite(site, grantedSiteIds.has(site.id), healthBySite.get(site.id)),
      )
      .sort((left, right) => left.slug.localeCompare(right.slug));
  }

  /** Every site with what the hub's last read of it said, for the hub itself to judge an upgrade by. */
  async listReports(): Promise<SiteReport[]> {
    const [sites, healthBySite] = await Promise.all([
      this.listAll(),
      this.mapHealthBySite(),
    ]);
    return sites.map((site) => ({
      displayName: site.displayName,
      status: toHubSiteStatus(healthBySite.get(site.id)),
    }));
  }

  private async mapHealthBySite(): Promise<Map<string, SiteHealthEntity>> {
    const records = await this.health.find();
    return new Map(records.map((record) => [record.siteId, record]));
  }
}

// FOR UPDATE makes a grant at the same moment wait, so nobody is given access the removal does not end and name.
function lockSite(
  manager: EntityManager,
  slug: string,
): Promise<SiteEntity | null> {
  return manager.getRepository(SiteEntity).findOne({
    where: { slug },
    lock: { mode: 'pessimistic_write' },
  });
}

async function listViewerEmails(
  manager: EntityManager,
  site: SiteEntity,
): Promise<string[]> {
  const grants = await manager.getRepository(SiteGrantEntity).find({
    where: { siteId: site.id },
    relations: { person: true },
    order: { grantedAt: 'ASC' },
  });
  return grants.flatMap((grant) => (grant.person ? [grant.person.email] : []));
}

// After the site, whose cascade waits for a ticket being issued under one of its grants.
async function deleteTickets(
  manager: EntityManager,
  site: SiteEntity,
): Promise<void> {
  await manager.getRepository(SiteTicketEntity).delete({ siteSlug: site.slug });
}

function siteAlreadyEntered(slug: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.SiteAlreadyEntered,
    message: `A site called ${slug} is already entered`,
  });
}
