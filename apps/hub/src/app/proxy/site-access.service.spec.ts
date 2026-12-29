import {
  buildHubConfig,
  buildPerson,
  buildSite,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { SessionsService } from '../auth/sessions.service';
import { PeopleService } from '../people/people.service';
import { GrantsService } from '../sites/grants.service';
import { SiteHandOffService } from '../sites/site-hand-off.service';
import { SitesService } from '../sites/sites.service';
import { SiteTicketsService } from '../tickets/site-tickets.service';
import { SiteAccessService } from './site-access.service';
import { SITE_SESSION_LIFETIME_MS } from './site-cookie';

const OWNER = buildPerson({
  id: 'person-owner',
  email: 'owner@example.com',
  isOwner: true,
});
const VISITOR = buildPerson();
const NORTH = buildSite({
  id: 'site-north',
  slug: 'north-greenhouse',
  displayName: 'North greenhouse',
});
const SOUTH = buildSite({
  id: 'site-south',
  slug: 'south-greenhouse',
  displayName: 'South greenhouse',
});

describe('SiteAccessService', () => {
  let tables: HubRepositories;
  let sessions: SessionsService;
  let grants: GrantsService;
  let handOff: SiteHandOffService;
  let access: SiteAccessService;
  let sessionId: string;

  beforeEach(async () => {
    tables = createHubRepositories();
    tables.people.rows.push(OWNER, VISITOR);
    tables.sites.rows.push(NORTH, SOUTH);
    const config = buildHubConfig();
    const sites = new SitesService(
      tables.sites.asRepository(),
      tables.grants.asRepository(),
      tables.siteHealth.asRepository(),
      tables.dataSource,
    );
    sessions = new SessionsService(
      tables.sessions.asRepository(),
      tables.refreshTokens.asRepository(),
      config,
      tables.clock,
      tables.revocations,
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
      config,
    );
    access = new SiteAccessService(
      sites,
      grants,
      sessions,
      handOff,
      config,
      tables.clock,
    );
    sessionId = (await sessions.start(VISITOR.id, null)).sessionId;
    await grants.grant('north-greenhouse', VISITOR.email, 'viewer', OWNER);
  });

  async function enterNorth(): Promise<string> {
    const { ticket } = await handOff.issueTicket(
      { person: VISITOR, sessionId },
      'north-greenhouse',
    );
    const arrival = await access.arrive(ticket, NORTH);
    if (!arrival.isAdmitted) {
      throw new Error(`Not admitted: ${arrival.reason}`);
    }
    return arrival.siteSessionToken;
  }

  it('finds the site a subdomain names, or none', async () => {
    expect(await access.findSite('north-greenhouse')).toEqual(NORTH);
    expect(await access.findSite('nowhere')).toBeNull();
  });

  it('turns a ticket into a session on that one site, for the person and session it was issued to', async () => {
    const token = await enterNorth();
    expect(await access.findLiveViewer(token, NORTH)).toEqual({
      sessionId,
      personId: VISITOR.id,
      site: NORTH,
      accessEndsAt: new Date(
        tables.clock.now().getTime() + SITE_SESSION_LIFETIME_MS,
      ),
    });
    expect(await access.findLiveViewer(token, SOUTH)).toBeNull();
    expect(await access.findLiveViewer(undefined, NORTH)).toBeNull();
  });

  it('refuses a ticket whose hub session ended before it was redeemed', async () => {
    const { ticket } = await handOff.issueTicket(
      { person: VISITOR, sessionId },
      'north-greenhouse',
    );
    await sessions.endSession(sessionId);
    expect(await access.arrive(ticket, NORTH)).toEqual({
      isAdmitted: false,
      reason: 'session-ended',
    });
  });

  it('passes a refused hand-off on with its reason', async () => {
    expect(await access.arrive('made-up', NORTH)).toEqual({
      isAdmitted: false,
      reason: 'unknown',
    });
  });

  it('stops finding the viewer once the grant is revoked, the session ends, or the cookie lapses', async () => {
    const token = await enterNorth();
    const viewer = await access.findLiveViewer(token, NORTH);
    if (!viewer) {
      throw new Error('Expected a viewer');
    }
    expect(await access.isStillLive(viewer)).toBe(true);

    await grants.revoke('north-greenhouse', VISITOR.id, OWNER);
    expect(await access.findLiveViewer(token, NORTH)).toBeNull();
    expect(await access.isStillLive(viewer)).toBe(false);

    await grants.grant('north-greenhouse', VISITOR.email, 'viewer', OWNER);
    expect(await access.isStillLive(viewer)).toBe(true);
    await sessions.endSession(sessionId);
    expect(await access.findLiveViewer(token, NORTH)).toBeNull();
    expect(await access.isStillLive(viewer)).toBe(false);
  });

  it('lets the site session lapse after its lifetime even while the grant holds', async () => {
    const token = await enterNorth();
    const viewer = await access.findLiveViewer(token, NORTH);
    tables.clock.advanceMilliseconds(SITE_SESSION_LIFETIME_MS);
    expect(await access.findLiveViewer(token, NORTH)).toBeNull();
    expect(viewer && (await access.isStillLive(viewer))).toBe(false);
  });

  async function findNorthViewer() {
    const viewer = await access.findLiveViewer(await enterNorth(), NORTH);
    if (!viewer) {
      throw new Error('Expected a viewer');
    }
    return viewer;
  }

  it('describes the site and the way back to the hub, with no other sites while only one is granted', async () => {
    expect(await access.describeContext(await findNorthViewer())).toEqual({
      site: { slug: 'north-greenhouse', displayName: 'North greenhouse' },
      allSitesAddress: 'http://localhost:4300/sites',
      otherSites: [],
    });
  });

  it('names another site only while the viewer holds a live grant on it', async () => {
    const viewer = await findNorthViewer();
    await grants.grant('south-greenhouse', VISITOR.email, 'viewer', OWNER);
    expect((await access.describeContext(viewer)).otherSites).toEqual([
      {
        slug: 'south-greenhouse',
        displayName: 'South greenhouse',
        openAddress: 'http://localhost:4300/sites/south-greenhouse/open',
      },
    ]);

    await grants.revoke('south-greenhouse', VISITOR.id, OWNER);
    expect((await access.describeContext(viewer)).otherSites).toEqual([]);
  });

  it("never names a site from someone else's grants", async () => {
    await grants.grant('south-greenhouse', OWNER.email, 'viewer', OWNER);
    expect(
      (await access.describeContext(await findNorthViewer())).otherSites,
    ).toEqual([]);
  });

  it('gives the owner no way in without a grant of their own', async () => {
    const ownerSession = (await sessions.start(OWNER.id, null)).sessionId;
    await expect(
      handOff.issueTicket(
        { person: OWNER, sessionId: ownerSession },
        'north-greenhouse',
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});
