import {
  buildLanBrokerUrl,
  resolveLifetimeSeconds,
} from './add-machine-settings';

describe('Add hardware settings', () => {
  it.each([
    [undefined, 900],
    ['20', 20],
    ['900', 900],
    ['3600', 900],
    ['0', 900],
    ['-5', 900],
    ['soon', 900],
  ])('reads a code lifetime of %s as %i s', (configured, seconds) => {
    expect(resolveLifetimeSeconds(configured)).toBe(seconds);
  });

  it('gives a new machine an address it can reach, without the server’s own login', () => {
    expect(
      buildLanBrokerUrl('mqtt://server:secret@127.0.0.1:1883', 'leader.local'),
    ).toBe('mqtt://leader.local:1883');
    expect(buildLanBrokerUrl('mqtt://192.0.2.10:1884', 'leader.local')).toBe(
      'mqtt://192.0.2.10:1884',
    );
  });
});
