import {
  buildHubConfig,
  buildPerson,
  buildSite,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { PeopleService } from '../people/people.service';
import {
  SITE_TICKET_LIFETIME_MS,
  SiteTicketsService,
} from '../tickets/site-tickets.service';
import { GrantsService } from './grants.service';
import { SiteHandOffService } from './site-hand-off.service';
import { SitesService } from './sites.service';

const OWNER = buildPerson({
  id: 'person-owner',
  email: 'owner@example.com',
  isOwner: true,
});
const VISITOR = buildPerson();
const TALDAIN = buildSite();
const ELANTRIS = buildSite({
  id: 'site-elantris',
  slug: 'elantris',
  displayName: 'Elantris',
});
const VISITOR_SIGNED_IN = { person: VISITOR, sessionId: 'session-visitor' };

describe('SiteHandOffService redeeming a ticket', () => {
  let tables: HubRepositories;
  let grants: GrantsService;
  let handOff: SiteHandOffService;

  beforeEach(async () => {
    tables = createHubRepositories();
    tables.people.rows.push(OWNER, VISITOR);
    tables.sites.rows.push(TALDAIN, ELANTRIS);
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
    handOff = new SiteHandOffService(
      sites,
      new SiteTicketsService(tables.tickets.asRepository(), tables.clock),
      tables.dataSource,
      buildHubConfig(),
    );
    await grants.grant('taldain', VISITOR.email, 'viewer', OWNER);
  });

  async function issueForTaldain(): Promise<string> {
    return (await handOff.issueTicket(VISITOR_SIGNED_IN, 'taldain')).ticket;
  }

  it('admits the person and session the ticket was issued to, once', async () => {
    const ticket = await issueForTaldain();
    expect(await handOff.redeemTicket(ticket, TALDAIN)).toEqual({
      isAdmitted: true,
      personId: VISITOR.id,
      sessionId: 'session-visitor',
    });
    expect(await handOff.redeemTicket(ticket, TALDAIN)).toEqual({
      isAdmitted: false,
      reason: 'already-redeemed',
    });
  });

  it('refuses a ticket at another site, an expired one and an unknown one', async () => {
    const ticket = await issueForTaldain();
    expect(await handOff.redeemTicket(ticket, ELANTRIS)).toEqual({
      isAdmitted: false,
      reason: 'other-site',
    });
    expect(await handOff.redeemTicket('made-up', TALDAIN)).toEqual({
      isAdmitted: false,
      reason: 'unknown',
    });
    const lapsing = await issueForTaldain();
    tables.clock.advanceMilliseconds(SITE_TICKET_LIFETIME_MS);
    expect(await handOff.redeemTicket(lapsing, TALDAIN)).toEqual({
      isAdmitted: false,
      reason: 'expired',
    });
  });

  it('refuses a ticket whose grant is gone by the time it is redeemed, and uses it up', async () => {
    const ticket = await issueForTaldain();
    tables.grants.rows.length = 0;
    expect(await handOff.redeemTicket(ticket, TALDAIN)).toEqual({
      isAdmitted: false,
      reason: 'no-live-grant',
    });
    expect(tables.tickets.rows[0].redeemedAt).toEqual(tables.clock.now());
  });

  it('refuses a ticket after a revoke, which takes the ticket with it', async () => {
    const ticket = await issueForTaldain();
    await grants.revoke('taldain', VISITOR.id, OWNER);
    expect(await handOff.redeemTicket(ticket, TALDAIN)).toEqual({
      isAdmitted: false,
      reason: 'unknown',
    });
  });
});
