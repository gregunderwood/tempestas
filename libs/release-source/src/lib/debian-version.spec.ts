import { compareDebianVersions } from './debian-version';

describe('compareDebianVersions', () => {
  it.each([
    ['0.4.0', '0.5.0'],
    ['0.4.0', '0.10.0'],
    ['0.4.0~rc.1', '0.4.0'],
    ['0.4.0', '0.4.0+3.gec887cd'],
    ['1.5.9~dev+1a2b3c4', '1.5.9'],
    ['1.0-1', '1.0-2'],
    ['1:9.0', '2:0.1'],
  ])('orders %s before %s, as dpkg does', (older, newer) => {
    expect(compareDebianVersions(older, newer)).toBeLessThan(0);
    expect(compareDebianVersions(newer, older)).toBeGreaterThan(0);
  });

  it('finds a version equal to itself', () => {
    expect(compareDebianVersions('0.4.0+next', '0.4.0+next')).toBe(0);
  });
});
