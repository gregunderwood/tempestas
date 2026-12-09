import { describeNewZoneProblem, readCreateZonePayload } from './new-zone-form';

const SEED_ROOM = {
  displayName: 'Seed room',
  slug: 'seed-room',
  timezone: 'America/Vancouver',
};

describe('describeNewZoneProblem', () => {
  it('finds nothing wrong with a named zone, a kebab-case slug and a timezone', () => {
    expect(describeNewZoneProblem(SEED_ROOM)).toBeNull();
  });

  it('asks for a name', () => {
    expect(describeNewZoneProblem({ ...SEED_ROOM, displayName: '  ' })).toBe(
      'Give the zone a name.',
    );
  });

  it.each(['Seed room', 'seed_room', 'seed--room', ''])(
    'says what a slug looks like when given %j',
    (slug) => {
      expect(describeNewZoneProblem({ ...SEED_ROOM, slug })).toContain(
        'such as seed-room',
      );
    },
  );

  it('asks for a timezone', () => {
    expect(describeNewZoneProblem({ ...SEED_ROOM, timezone: '' })).toBe(
      'Choose a timezone.',
    );
  });
});

describe('readCreateZonePayload', () => {
  it('trims what was typed', () => {
    expect(
      readCreateZonePayload({
        displayName: ' Seed room ',
        slug: ' seed-room',
        timezone: 'America/Vancouver ',
      }),
    ).toEqual(SEED_ROOM);
  });
});
