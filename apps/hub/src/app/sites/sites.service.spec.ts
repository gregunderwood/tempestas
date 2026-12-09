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
    expect(await sites.listVisibleTo(owner)).toEqual([
      { slug: 'elantris', displayName: 'Elantris', hasViewerGrant: true },
      { slug: 'taldain', displayName: 'Taldain', hasViewerGrant: false },
    ]);
    expect(await sites.listVisibleTo(visitor)).toEqual([
      { slug: 'taldain', displayName: 'Taldain', hasViewerGrant: true },
    ]);
    expect(await sites.listVisibleTo(newcomer)).toEqual([]);
  });
});
