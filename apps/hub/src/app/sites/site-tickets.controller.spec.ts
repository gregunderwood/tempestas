import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ApiErrorCode } from '@tempestas/domain';
import {
  buildHubConfig,
  buildPerson,
  buildSite,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { SignedInGuard } from '../auth/signed-in.guard';
import type { SignedIn } from '../auth/signed-in-request';
import { PeopleService } from '../people/people.service';
import { SiteTicketsService } from '../tickets/site-tickets.service';
import { GrantsService } from './grants.service';
import { SiteHandOffService } from './site-hand-off.service';
import { SiteTicketsController } from './site-tickets.controller';
import { SitesService } from './sites.service';

const OWNER = buildPerson({
  id: 'person-owner',
  email: 'owner@example.com',
  isOwner: true,
});
const VISITOR = buildPerson();
const NEWCOMER = buildPerson({
  id: 'person-newcomer',
  email: 'newcomer@example.com',
});

function signedInAs(person: typeof VISITOR): SignedIn {
  return { person, sessionId: `session-${person.id}` };
}

describe('SiteTicketsController', () => {
  let tables: HubRepositories;
  let grants: GrantsService;
  let tickets: SiteTicketsService;
  let controller: SiteTicketsController;

  beforeEach(async () => {
    tables = createHubRepositories();
    tables.people.rows.push(OWNER, VISITOR, NEWCOMER);
    tables.sites.rows.push(
      buildSite(),
      buildSite({
        id: 'site-elantris',
        slug: 'elantris',
        displayName: 'Elantris',
      }),
    );
    const sites = new SitesService(
      tables.sites.asRepository(),
      tables.grants.asRepository(),
      tables.siteHealth.asRepository(),
      tables.dataSource,
    );
    grants = new GrantsService(
      sites,
      new PeopleService(tables.people.asRepository(), tables.clock),
      tables.grants.asRepository(),
      tables.grantEvents.asRepository(),
      tables.dataSource,
      tables.revocations,
    );
    tickets = new SiteTicketsService(
      tables.tickets.asRepository(),
      tables.clock,
    );
    controller = new SiteTicketsController(
      new SiteHandOffService(
        sites,
        tickets,
        tables.dataSource,
        buildHubConfig({ siteOrigin: new URL('https://tempestas.app') }),
      ),
    );
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
  });

  it('is only reachable signed in', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SiteTicketsController)).toEqual(
      [SignedInGuard],
    );
  });

  it('issues a ticket for the site the person holds a grant on, good there and nowhere else, with where to take it', async () => {
    const { ticket, enterUrl } = await controller.issue(
      'taldain',
      signedInAs(VISITOR),
    );
    expect(enterUrl).toBe(
      `https://taldain.tempestas.app/.hub/enter?ticket=${ticket}`,
    );
    expect(tables.tickets.rows).toHaveLength(1);
    expect(await tickets.redeem(ticket, 'elantris')).toMatchObject({
      isRedeemed: false,
    });
    expect(await tickets.redeem(ticket, 'taldain')).toEqual({
      isRedeemed: true,
      personId: VISITOR.id,
      sessionId: `session-${VISITOR.id}`,
    });
  });

  it('answers 403 and writes no ticket for a site the person holds no grant on', async () => {
    for (const [slug, person] of [
      ['elantris', VISITOR],
      ['taldain', NEWCOMER],
      ['taldain', OWNER],
    ] as const) {
      const refused = controller.issue(slug, signedInAs(person));
      await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
      await expect(refused).rejects.toMatchObject({
        response: { code: ApiErrorCode.SiteAccessDenied },
      });
    }
    expect(tables.tickets.rows).toHaveLength(0);
  });

  it('answers 403 and writes no ticket once the grant is revoked', async () => {
    await grants.revoke('taldain', VISITOR.id, OWNER);
    await expect(
      controller.issue('taldain', signedInAs(VISITOR)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tables.tickets.rows).toHaveLength(0);
  });

  it('answers 404 and writes no ticket for a site nobody entered', async () => {
    await expect(
      controller.issue('nowhere', signedInAs(VISITOR)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tables.tickets.rows).toHaveLength(0);
  });
});
