import { BadRequestException, ConflictException } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import {
  buildPerson,
  buildSite,
  createHubRepositories,
  type HubRepositories,
} from '../../testing/hub.fixtures';
import { SitesService } from './sites.service';

describe('SitesService', () => {
  let tables: HubRepositories;
  let sites: SitesService;

  beforeEach(() => {
    tables = createHubRepositories();
    sites = new SitesService(
      tables.sites.asRepository(),
      tables.grants.asRepository(),
      tables.siteHealth.asRepository(),
    );
  });

  it('enters a site as the owner typed it, trimmed', async () => {
    const entered = await sites.enter({
      slug: ' taldain ',
      displayName: ' Taldain ',
      leaderAddress: '100.64.0.50',
    });
    expect(entered).toEqual({
      slug: 'taldain',
      displayName: 'Taldain',
      leaderAddress: '100.64.0.50',
    });
    expect(await sites.findBySlug('taldain')).not.toBeNull();
  });

  it('refuses a slug that is already entered', async () => {
    tables.sites.rows.push(buildSite());
    const again = sites.enter({
      slug: 'taldain',
      displayName: 'Another',
      leaderAddress: 'taldain.example.ts.net',
    });
    await expect(again).rejects.toBeInstanceOf(ConflictException);
    await expect(again).rejects.toMatchObject({
      response: { code: ApiErrorCode.SiteAlreadyEntered },
    });
  });

  it.each([
    ['a slug that is not a DNS label', 'Tal_dain', 'Taldain', '100.64.0.50'],
    ['an empty display name', 'taldain', '  ', '100.64.0.50'],
    ['an address with a scheme', 'taldain', 'Taldain', 'http://100.64.0.50'],
    ['an address with a port', 'taldain', 'Taldain', '100.64.0.50:7000'],
  ])('refuses %s', async (_case, slug, displayName, leaderAddress) => {
    await expect(
      sites.enter({ slug, displayName, leaderAddress }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tables.sites.rows).toHaveLength(0);
  });

  it('shows the owner every site, and anyone else only the sites granted to them, marking the ones each may open', async () => {
    const owner = buildPerson({ id: 'person-owner', isOwner: true });
    const visitor = buildPerson();
    const newcomer = buildPerson({ id: 'person-newcomer' });
    tables.sites.rows.push(
      buildSite(),
      buildSite({
        id: 'site-elantris',
        slug: 'elantris',
        displayName: 'Elantris',
      }),
    );
    tables.grants.rows.push({
      id: 'grant-1',
      siteId: 'site-taldain',
      personId: visitor.id,
      role: 'viewer',
      grantedByPersonId: owner.id,
      grantedAt: new Date(),
    });
    tables.grants.rows.push({
      id: 'grant-2',
      siteId: 'site-elantris',
      personId: owner.id,
      role: 'viewer',
      grantedByPersonId: owner.id,
      grantedAt: new Date(),
    });
    expect(await sites.listVisibleTo(owner)).toMatchObject([
      { slug: 'elantris', displayName: 'Elantris', hasViewerGrant: true },
      { slug: 'taldain', displayName: 'Taldain', hasViewerGrant: false },
    ]);
    expect(await sites.listVisibleTo(visitor)).toMatchObject([
      { slug: 'taldain', displayName: 'Taldain', hasViewerGrant: true },
    ]);
    expect(await sites.listVisibleTo(newcomer)).toEqual([]);
  });

  it('gives each site what its leader last reported, and a site never read as unchecked', async () => {
    const owner = buildPerson({ id: 'person-owner', isOwner: true });
    const seenAt = new Date('2026-12-23T09:00:00.000Z');
    const checkedAt = new Date('2026-12-23T12:00:00.000Z');
    tables.sites.rows.push(
      buildSite(),
      buildSite({ id: 'site-elantris', slug: 'elantris' }),
      buildSite({ id: 'site-patji', slug: 'patji' }),
    );
    tables.siteHealth.rows.push(
      {
        siteId: 'site-taldain',
        isReachable: true,
        checkedAt,
        lastSeenAt: checkedAt,
        productVersion: '0.3.0',
        hubContract: '1.1',
        availableRelease: '0.4.0',
        reportsRelease: true,
      },
      {
        siteId: 'site-elantris',
        isReachable: false,
        checkedAt,
        lastSeenAt: seenAt,
        productVersion: '0.2.0',
        hubContract: '1.0',
        availableRelease: null,
        reportsRelease: false,
      },
    );
    const statuses = (await sites.listVisibleTo(owner)).map((site) => [
      site.slug,
      site.status,
    ]);
    expect(statuses).toEqual([
      [
        'elantris',
        {
          reach: 'unreachable',
          productVersion: '0.2.0',
          hubContract: '1.0',
          availableRelease: null,
          reportsRelease: false,
          lastSeenAt: seenAt.toISOString(),
          checkedAt: checkedAt.toISOString(),
        },
      ],
      [
        'patji',
        {
          reach: 'unchecked',
          productVersion: null,
          hubContract: null,
          availableRelease: null,
          reportsRelease: false,
          lastSeenAt: null,
          checkedAt: null,
        },
      ],
      [
        'taldain',
        {
          reach: 'reachable',
          productVersion: '0.3.0',
          hubContract: '1.1',
          availableRelease: '0.4.0',
          reportsRelease: true,
          lastSeenAt: checkedAt.toISOString(),
          checkedAt: checkedAt.toISOString(),
        },
      ],
    ]);
  });
});
