import { hostname } from 'node:os';
import {
  isLoopbackHost,
  isThisMachinesAddress,
  readLanHostName,
} from './this-machine';

describe('this machine’s names', () => {
  it.each(['localhost', '127.0.0.1', '127.0.1.1', '::1', '[::1]'])(
    'takes %s as loopback',
    (host) => expect(isLoopbackHost(host)).toBe(true),
  );

  it('does not take a name that only begins like loopback as loopback', () => {
    expect(isLoopbackHost('127.example.net')).toBe(false);
  });

  it('knows itself by its host name and its .local name', () => {
    expect(isThisMachinesAddress(hostname())).toBe(true);
    expect(isThisMachinesAddress(readLanHostName())).toBe(true);
    expect(isThisMachinesAddress('mirror.example.net')).toBe(false);
  });

  it('drops any domain from the name it gives the LAN', () => {
    expect(readLanHostName('Leader.example.net')).toBe('leader.local');
  });
});
