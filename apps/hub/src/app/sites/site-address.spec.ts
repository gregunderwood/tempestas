import {
  buildSiteEnterUrl,
  buildSiteOrigin,
  isUnderSiteOrigin,
  readSiteSlug,
} from './site-address';

const PRODUCTION = new URL('https://tempestas.app');
const LOCAL = new URL('http://localhost:7100');

describe('readSiteSlug', () => {
  it.each([
    ['north-greenhouse.tempestas.app', PRODUCTION, 'north-greenhouse'],
    ['North-Greenhouse.Tempestas.App', PRODUCTION, 'north-greenhouse'],
    ['north-greenhouse.tempestas.app:443', PRODUCTION, 'north-greenhouse'],
    ['north-greenhouse.localhost:7100', LOCAL, 'north-greenhouse'],
  ])('reads %s as a site', (host, siteOrigin, slug) => {
    expect(readSiteSlug(host, siteOrigin)).toBe(slug);
  });

  it.each([
    [undefined],
    [''],
    ['tempestas.app'],
    ['.tempestas.app'],
    ['a.b.tempestas.app'],
    ['-north.tempestas.app'],
    ['north_greenhouse.tempestas.app'],
    ['north.tempestas.app.evil.example'],
    ['northtempestas.app'],
    ['hub:7100'],
    ['[::1]:7100'],
  ])('reads %s as no site at all', (host) => {
    expect(readSiteSlug(host, PRODUCTION)).toBeNull();
  });
});

describe('isUnderSiteOrigin', () => {
  it.each([
    ['north-greenhouse.tempestas.app'],
    ['north_greenhouse.tempestas.app'],
    ['a.b.tempestas.app:443'],
  ])('counts %s as under the sites, valid site or not', (host) => {
    expect(isUnderSiteOrigin(host, PRODUCTION)).toBe(true);
  });

  it.each([
    [undefined],
    ['tempestas.app'],
    ['northtempestas.app'],
    ['north.tempestas.app.evil.example'],
    ['hub:7100'],
  ])("leaves %s to the hub's own address", (host) => {
    expect(isUnderSiteOrigin(host, PRODUCTION)).toBe(false);
  });
});

describe('the site addresses the hub sends people to', () => {
  it('puts the slug in front of the sites host, keeping its scheme and port', () => {
    expect(buildSiteOrigin('north-greenhouse', PRODUCTION)).toBe(
      'https://north-greenhouse.tempestas.app',
    );
    expect(buildSiteOrigin('north-greenhouse', LOCAL)).toBe(
      'http://north-greenhouse.localhost:7100',
    );
  });

  it('carries the ticket to the entry path on the site', () => {
    expect(buildSiteEnterUrl('north-greenhouse', 'a-b_c', PRODUCTION)).toBe(
      'https://north-greenhouse.tempestas.app/.hub/enter?ticket=a-b_c',
    );
  });
});
