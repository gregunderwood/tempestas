import { deriveZoneSlug, ZONE_SLUG_PATTERN } from './zone.model';

describe('deriveZoneSlug', () => {
  it.each([
    ['Seed room', 'seed-room'],
    ['  Seed   Room 2 ', 'seed-room-2'],
    ['Pépinière', 'pepiniere'],
    ['North/South end', 'north-south-end'],
    ['---', ''],
  ])('makes %j into %j', (displayName, slug) => {
    expect(deriveZoneSlug(displayName)).toBe(slug);
  });

  it('makes a slug the server accepts from any name with a letter or digit', () => {
    expect(ZONE_SLUG_PATTERN.test(deriveZoneSlug('Grow tent #3!'))).toBe(true);
  });
});
