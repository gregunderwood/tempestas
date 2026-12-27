import { describeRequestSource } from './request-source';

describe('describeRequestSource', () => {
  it.each([
    ['::ffff:192.168.10.20', '192.168.10.20'],
    ['192.168.10.20', '192.168.10.20'],
    ['fe80::1', 'fe80::1'],
    ['::1', '::1'],
    [undefined, 'unknown'],
    ['', 'unknown'],
  ])('describes %j as %j', (address, described) => {
    expect(describeRequestSource(address)).toBe(described);
  });
});
