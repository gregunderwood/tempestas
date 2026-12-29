import { hostname } from 'node:os';
import { isLoopbackHost, isThisBoxsAddress, readLanHostName } from './this-box';

describe('this box’s names', () => {
  it.each(['localhost', '127.0.0.1', '127.0.1.1', '::1', '[::1]'])(
    'takes %s as loopback',
    (host) => expect(isLoopbackHost(host)).toBe(true),
  );

  it('does not take a name that only begins like loopback as loopback', () => {
    expect(isLoopbackHost('127.example.net')).toBe(false);
  });

  it('knows itself by its host name and its .local name', () => {
    expect(isThisBoxsAddress(hostname())).toBe(true);
    expect(isThisBoxsAddress(readLanHostName())).toBe(true);
    expect(isThisBoxsAddress('mirror.example.net')).toBe(false);
  });

  it('drops any domain from the name it gives the LAN', () => {
    expect(readLanHostName('Leader.example.net')).toBe('leader.local');
  });
});
