import { resolveIanaTimezone } from './iana-timezone';

describe('resolveIanaTimezone', () => {
  it.each([
    ['America/Vancouver', 'America/Vancouver'],
    ['america/vancouver', 'America/Vancouver'],
    ['UTC', 'UTC'],
    ['Etc/GMT+5', 'Etc/GMT+5'],
  ])('accepts %j as %j', (name, resolved) => {
    expect(resolveIanaTimezone(name)).toBe(resolved);
  });

  it.each(['Mars/Olympus', '+05:00', '-0800', '', ' America/Vancouver'])(
    'refuses %j',
    (name) => {
      expect(resolveIanaTimezone(name)).toBeNull();
    },
  );
});
