import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  ApiErrorCode,
  HUB_SITE_ROLES,
  type HubSiteAccess,
  type HubSiteGrant,
  type HubSiteRole,
} from '@tempestas/domain';
import { DataSource, type EntityManager, IsNull, Repository } from 'typeorm';
import { AccessRevocations } from '../common/access-revocations';
import { isUniqueViolation } from '../common/postgres-errors';
import type { PersonEntity } from '../people/models';
import { PeopleService } from '../people/people.service';
import { SiteTicketEntity } from '../tickets/models';
import {
  toHubManagedSite,
  toHubSiteGrant,
  toHubSiteGrantEvent,
} from './hub-site';
import { SiteEntity, SiteGrantEntity, SiteGrantEventEntity } from './models';
import { SitesService } from './sites.service';

/** Who may view which site. Every grant and revoke is written with its history line in one transaction. */
@Injectable()
export class GrantsService {
  constructor(
    private readonly sites: SitesService,
    private readonly people: PeopleService,
    @InjectRepository(SiteGrantEntity)
    private readonly grants: Repository<SiteGrantEntity>,
    @InjectRepository(SiteGrantEventEntity)
    private readonly events: Repository<SiteGrantEventEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly revocations: AccessRevocations,
  ) {}

  async grant(
    slug: string,
    email: string,
    role: HubSiteRole,
    grantedBy: PersonEntity,
  ): Promise<HubSiteGrant> {
    refuseAnyRoleButViewer(role);
    const site = await this.findSiteOrFail(slug);
    const person = await this.findInvitedOrFail(email);
    if (await this.findLiveGrant(site.id, person.id)) {
      throw grantExists(person.email, site.slug);
    }
    try {
      const grant = await this.dataSource.transaction((manager) =>
        recordGrant(manager, site, person, role, grantedBy),
      );
      return toHubSiteGrant({ ...grant, person, grantedBy });
    } catch (error) {
      throw isUniqueViolation(error)
        ? grantExists(person.email, site.slug)
        : error;
    }
  }

  async revoke(
    slug: string,
    personId: string,
    revokedBy: PersonEntity,
  ): Promise<void> {
    const site = await this.findSiteOrFail(slug);
    const isRevoked = await this.dataSource.transaction((manager) =>
      recordRevoke(manager, site, personId, revokedBy),
    );
    if (!isRevoked) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: `That person holds no grant on ${site.slug}`,
      });
    }
    this.revocations.announce({ kind: 'grant', siteId: site.id, personId });
  }

  findLiveGrant(
    siteId: string,
    personId: string,
  ): Promise<SiteGrantEntity | null> {
    return this.grants.findOneBy({ siteId, personId });
  }

  async listGrantedSites(personId: string): Promise<SiteEntity[]> {
    const grants = await this.grants.find({
      where: { personId },
      relations: { site: true },
    });
    return grants.flatMap((grant) => (grant.site ? [grant.site] : []));
  }

  async listAccess(): Promise<HubSiteAccess[]> {
    const [sites, grants, events] = await Promise.all([
      this.sites.listAll(),
      this.grants.find({
        relations: { person: true, grantedBy: true },
        order: { grantedAt: 'ASC' },
      }),
      this.events.find({
        relations: { person: true, actedBy: true },
        order: { actedAt: 'DESC' },
      }),
    ]);
    return sites.map((site) => ({
      site: toHubManagedSite(site),
      grants: grants
        .filter((grant) => grant.siteId === site.id)
        .map(toHubSiteGrant),
      history: events
        .filter((event) => event.siteId === site.id)
        .map(toHubSiteGrantEvent),
    }));
  }

  private async findSiteOrFail(slug: string): Promise<SiteEntity> {
    const site = await this.sites.findBySlug(slug);
    if (!site) {
      throw siteNotFound(slug);
    }
    return site;
  }

  private async findInvitedOrFail(email: string): Promise<PersonEntity> {
    const person = await this.people.findByEmail(email);
    if (!person) {
      throw new NotFoundException({
        code: ApiErrorCode.PersonNotInvited,
        message: 'Invite that person before giving them access to a site',
      });
    }
    return person;
  }
}

async function recordGrant(
  manager: EntityManager,
  site: SiteEntity,
  person: PersonEntity,
  role: HubSiteRole,
  grantedBy: PersonEntity,
): Promise<SiteGrantEntity> {
  const grants = manager.getRepository(SiteGrantEntity);
  const grant = await grants.save(
    grants.create({
      siteId: site.id,
      personId: person.id,
      role,
      grantedByPersonId: grantedBy.id,
    }),
  );
  await manager.getRepository(SiteGrantEventEntity).insert({
    siteId: site.id,
    personId: person.id,
    role,
    action: 'granted',
    actedByPersonId: grantedBy.id,
  });
  return grant;
}

/** False when there was no live grant to revoke, including when a revoke at the same moment won. */
async function recordRevoke(
  manager: EntityManager,
  site: SiteEntity,
  personId: string,
  revokedBy: PersonEntity,
): Promise<boolean> {
  const grants = manager.getRepository(SiteGrantEntity);
  const grant = await grants.findOneBy({ siteId: site.id, personId });
  const deleted = grant ? await grants.delete({ id: grant.id }) : null;
  if (!grant || deleted?.affected !== 1) {
    return false;
  }
  await manager.getRepository(SiteGrantEventEntity).insert({
    siteId: site.id,
    personId,
    role: grant.role,
    action: 'revoked',
    actedByPersonId: revokedBy.id,
  });
  // A ticket issued just before the revoke must not still carry the person in.
  await manager.getRepository(SiteTicketEntity).delete({
    personId,
    siteSlug: site.slug,
    redeemedAt: IsNull(),
  });
  return true;
}

// The database refuses any other role too; this answers with a 400 rather than a failed insert.
function refuseAnyRoleButViewer(role: string): void {
  if (!(HUB_SITE_ROLES as readonly string[]).includes(role)) {
    throw new BadRequestException({
      code: ApiErrorCode.ValidationFailed,
      message: `A site grant may only be ${HUB_SITE_ROLES.join(', ')}`,
    });
  }
}

export function siteNotFound(slug: string): NotFoundException {
  return new NotFoundException({
    code: ApiErrorCode.NotFound,
    message: `No site is called ${slug}`,
  });
}

function grantExists(email: string, slug: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.SiteGrantExists,
    message: `${email} already holds a grant on ${slug}`,
  });
}
