import {
  compareReleaseVersions,
  readReleaseTagVersion,
} from './release-version';

describe('compareReleaseVersions', () => {
  it.each([
    ['0.4.0', '0.5.0'],
    ['0.9.0', '0.10.0'],
    ['0.5.0-rc.2', '0.5.0-rc.10'],
    ['0.5.0-rc.10', '0.5.0'],
    ['v0.4.0', 'v0.4.1'],
  ])('orders %s before %s', (older, newer) => {
    expect(compareReleaseVersions(older, newer)).toBe(-1);
    expect(compareReleaseVersions(newer, older)).toBe(1);
  });

  it('takes a checkout build of a release as that release', () => {
    expect(compareReleaseVersions('0.4.0+3.gec887cd', '0.4.0')).toBe(0);
  });

  it('cannot order what is not a release version', () => {
    expect(compareReleaseVersions('unknown', '0.4.0')).toBeNull();
  });
});

describe('readReleaseTagVersion', () => {
  it('drops the v of a release tag and refuses anything else', () => {
    expect(readReleaseTagVersion('v0.5.0-rc.1')).toBe('0.5.0-rc.1');
    expect(readReleaseTagVersion('0.5.0')).toBeNull();
  });
});
