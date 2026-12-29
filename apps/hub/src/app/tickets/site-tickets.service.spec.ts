import {
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import {
  SITE_TICKET_LIFETIME_MS,
  SiteTicketsService,
} from './site-tickets.service';

const HOLDER = { personId: 'person-visitor', sessionId: 'session-visitor' };

describe('SiteTicketsService', () => {
  let tables: HubRepositories;
  let tickets: SiteTicketsService;

  beforeEach(() => {
    tables = createHubRepositories();
    tickets = new SiteTicketsService(
      tables.tickets.asRepository(),
      tables.clock,
    );
  });

  it('carries the person to the site it was issued for, once', async () => {
    const ticket = await tickets.issue(HOLDER, 'taldain');
    expect(tables.tickets.rows[0].tokenHash).not.toBe(ticket);
    expect(await tickets.redeem(ticket, 'taldain')).toEqual({
      isRedeemed: true,
      personId: 'person-visitor',
      sessionId: 'session-visitor',
    });
    expect(await tickets.redeem(ticket, 'taldain')).toEqual({
      isRedeemed: false,
      reason: 'already-redeemed',
    });
  });

  it('refuses a ticket at another site, and an unknown one', async () => {
    const ticket = await tickets.issue(HOLDER, 'taldain');
    expect(await tickets.redeem(ticket, 'elantris')).toEqual({
      isRedeemed: false,
      reason: 'other-site',
    });
    expect(await tickets.redeem('made-up', 'taldain')).toEqual({
      isRedeemed: false,
      reason: 'unknown',
    });
  });

  it('refuses a ticket after its 30 seconds, and clears expired ones', async () => {
    const ticket = await tickets.issue(HOLDER, 'taldain');
    tables.clock.advanceMilliseconds(SITE_TICKET_LIFETIME_MS);
    expect(await tickets.redeem(ticket, 'taldain')).toEqual({
      isRedeemed: false,
      reason: 'expired',
    });
    tables.clock.advanceMilliseconds(1);
    await tickets.issue(HOLDER, 'taldain');
    expect(tables.tickets.rows).toHaveLength(1);
  });

  it('refuses the loser when the same ticket is presented twice at once', async () => {
    const ticket = await tickets.issue(HOLDER, 'taldain');
    vi.spyOn(tables.tickets, 'update').mockResolvedValueOnce({
      affected: 0,
      raw: [],
      generatedMaps: [],
    });
    expect(await tickets.redeem(ticket, 'taldain')).toEqual({
      isRedeemed: false,
      reason: 'already-redeemed',
    });
  });
});
