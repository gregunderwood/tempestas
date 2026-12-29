import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ApiErrorCode, type HubSiteRole } from '@tempestas/domain';
import {
  buildPerson,
  buildSite,
  createHubRepositories,
  type HubRepositories,
  SIGN_IN_INSTANT,
} from '../../testing/hub.fixtures';
import { PeopleService } from '../people/people.service';
import { GrantsService } from './grants.service';
import { SitesService } from './sites.service';

const OWNER = buildPerson({
  id: 'person-owner',
  email: 'owner@example.com',
  isOwner: true,
});
const VISITOR = buildPerson({ displayName: 'Vera Visitor' });
const TALDAIN = buildSite();
const ELANTRIS = buildSite({
  id: 'site-elantris',
  slug: 'elantris',
  displayName: 'Elantris',
});

describe('GrantsService', () => {
  let tables: HubRepositories;
  let grants: GrantsService;

  beforeEach(() => {
    tables = createHubRepositories();
    tables.people.rows.push(OWNER, VISITOR);
    tables.sites.rows.push(TALDAIN, ELANTRIS);
    grants = new GrantsService(
      new SitesService(
        tables.sites.asRepository(),
        tables.grants.asRepository(),
        tables.siteHealth.asRepository(),
        tables.dataSource,
      ),
      new PeopleService(tables.people.asRepository(), tables.clock),
      tables.grants.asRepository(),
      tables.grantEvents.asRepository(),
      tables.dataSource,
      tables.revocations,
    );
  });

  it('grants viewer on one site and records who granted it and when', async () => {
    const granted = await grants.grant(
      'taldain',
      ' Visitor@Example.com',
      'viewer',
      OWNER,
    );
    expect(granted).toEqual({
      personId: VISITOR.id,
      personEmail: 'visitor@example.com',
      personDisplayName: 'Vera Visitor',
      role: 'viewer',
      grantedAt: SIGN_IN_INSTANT.toISOString(),
      grantedByEmail: 'owner@example.com',
    });
    expect(await grants.findLiveGrant(TALDAIN.id, VISITOR.id)).not.toBeNull();
    expect(await grants.findLiveGrant(ELANTRIS.id, VISITOR.id)).toBeNull();
    expect(tables.grantEvents.rows).toEqual([
      expect.objectContaining({
        siteId: TALDAIN.id,
        personId: VISITOR.id,
        role: 'viewer',
        action: 'granted',
        actedByPersonId: OWNER.id,
        actedAt: SIGN_IN_INSTANT,
      }),
    ]);
  });

  it.each(['operator', 'owner', 'admin', ''])(
    'refuses to grant the role %j, and writes nothing',
    async (role) => {
      const refused = grants.grant(
        'taldain',
        VISITOR.email,
        role as HubSiteRole,
        OWNER,
      );
      await expect(refused).rejects.toBeInstanceOf(BadRequestException);
      expect(tables.grants.rows).toHaveLength(0);
      expect(tables.grantEvents.rows).toHaveLength(0);
    },
  );

  it('refuses a second grant to the same person on the same site', async () => {
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
    const again = grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
    await expect(again).rejects.toBeInstanceOf(ConflictException);
    await expect(again).rejects.toMatchObject({
      response: { code: ApiErrorCode.SiteGrantExists },
    });
    expect(tables.grantEvents.rows).toHaveLength(1);
  });

  it('refuses a grant on an unknown site, or to someone never invited', async () => {
    await expect(
      grants.grant('nowhere', VISITOR.email, 'viewer', OWNER),
    ).rejects.toMatchObject({ response: { code: ApiErrorCode.NotFound } });
    await expect(
      grants.grant('taldain', 'stranger@example.com', 'viewer', OWNER),
    ).rejects.toMatchObject({
      response: { code: ApiErrorCode.PersonNotInvited },
    });
    expect(tables.grants.rows).toHaveLength(0);
  });

  it('revokes, records who revoked it and when, and cancels any unredeemed ticket for that site', async () => {
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
    tables.tickets.rows.push(
      buildTicket({ id: 'taldain-ticket', siteSlug: 'taldain' }),
      buildTicket({ id: 'elantris-ticket', siteSlug: 'elantris' }),
    );
    tables.clock.advanceMilliseconds(60_000);
    await grants.revoke('taldain', VISITOR.id, OWNER);
    expect(await grants.findLiveGrant(TALDAIN.id, VISITOR.id)).toBeNull();
    expect(tables.grantEvents.rows[1]).toMatchObject({
      action: 'revoked',
      role: 'viewer',
      personId: VISITOR.id,
      actedByPersonId: OWNER.id,
      actedAt: tables.clock.now(),
    });
    expect(tables.tickets.rows.map((ticket) => ticket.id)).toEqual([
      'elantris-ticket',
    ]);
  });

  it('announces a revoke once it is recorded, so the open sockets of that person on that site close at once', async () => {
    const announced: unknown[] = [];
    tables.revocations.subscribe((revocation) => announced.push(revocation));
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
    expect(announced).toEqual([]);
    await grants.revoke('taldain', VISITOR.id, OWNER);
    await expect(
      grants.revoke('taldain', VISITOR.id, OWNER),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(announced).toEqual([
      { kind: 'grant', siteId: TALDAIN.id, personId: VISITOR.id },
    ]);
  });

  it('answers 404 for a revoke with no live grant, and records nothing', async () => {
    const revoked = grants.revoke('taldain', VISITOR.id, OWNER);
    await expect(revoked).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      grants.revoke('nowhere', VISITOR.id, OWNER),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tables.grantEvents.rows).toHaveLength(0);
  });

  it('lists every site with its grants and its history, newest first', async () => {
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
    tables.clock.advanceMilliseconds(60_000);
    await grants.revoke('taldain', VISITOR.id, OWNER);
    tables.clock.advanceMilliseconds(60_000);
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);

    const access = await grants.listAccess();
    expect(access.map((entry) => entry.site.slug)).toEqual([
      'elantris',
      'taldain',
    ]);
    const [elantris, taldain] = access;
    expect(elantris).toMatchObject({ grants: [], history: [] });
    expect(taldain.site).toEqual({
      slug: 'taldain',
      displayName: 'Taldain',
      leaderAddress: '100.64.0.50',
    });
    expect(taldain.grants.map((grant) => grant.personEmail)).toEqual([
      'visitor@example.com',
    ]);
    expect(
      taldain.history.map((event) => [event.action, event.actedByEmail]),
    ).toEqual([
      ['granted', 'owner@example.com'],
      ['revoked', 'owner@example.com'],
      ['granted', 'owner@example.com'],
    ]);
    expect(taldain.history[0].actedAt > taldain.history[2].actedAt).toBe(true);
  });
});

function buildTicket(overrides: {
  id: string;
  siteSlug: string;
}): HubRepositories['tickets']['rows'][number] {
  return {
    tokenHash: `hash-${overrides.id}`,
    personId: VISITOR.id,
    sessionId: 'session-visitor',
    expiresAt: new Date(SIGN_IN_INSTANT.getTime() + 30_000),
    redeemedAt: null,
    ...overrides,
  };
}
