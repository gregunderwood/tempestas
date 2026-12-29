import type {
  AvailableRelease,
  HubContractRange,
  HubSiteStatus,
} from '@tempestas/domain';
import {
  findSiteBlockers,
  findSiteCheck,
  type GuardedSite,
} from './upgrade-guard';

const DROPS_1_0: HubContractRange = {
  major: 1,
  oldestMinor: 1,
  newestMinor: 2,
};

function release(range: HubContractRange | null = DROPS_1_0): AvailableRelease {
  return {
    version: '0.6.0',
    signedAt: '2026-12-26T15:00:00.000Z',
    notes: null,
    packages: [],
    hubContractRange: range,
  };
}

function site(
  displayName: string,
  status: Partial<HubSiteStatus> = {},
): GuardedSite {
  return {
    displayName,
    status: {
      reach: 'reachable',
      productVersion: '0.5.0',
      hubContract: '1.1',
      availableRelease: null,
      reportsRelease: true,
      lastSeenAt: null,
      checkedAt: null,
      ...status,
    },
  };
}

describe('findSiteBlockers', () => {
  it('lets a release through that serves every site', () => {
    expect(
      findSiteBlockers(release(), [
        site('North'),
        site('South', { hubContract: '1.2' }),
      ]),
    ).toEqual([]);
  });

  it('lets a site on a newer minor through, which only adds to what the hub serves', () => {
    expect(
      findSiteBlockers(release(), [site('North', { hubContract: '1.9' })]),
    ).toEqual([]);
  });

  it('names the site whose contract the release drops, and what to do', () => {
    expect(
      findSiteBlockers(release(), [
        site('North'),
        site('Taldain', { hubContract: '1.0' }),
      ]),
    ).toEqual([
      '0.6.0 drops hub contract 1.0, and Taldain still reports 1.0: upgrade Taldain first.',
    ]);
  });

  it('reads a site that names no contract as 1.0', () => {
    expect(
      findSiteBlockers(release(), [site('Taldain', { hubContract: null })]),
    ).toEqual([
      '0.6.0 drops hub contract 1.0, and Taldain still reports 1.0: upgrade Taldain first.',
    ]);
  });

  it('refuses another major either way', () => {
    const next = release({ major: 2, oldestMinor: 0, newestMinor: 0 });

    expect(
      findSiteBlockers(next, [
        site('Behind', { hubContract: '1.9' }),
        site('Ahead', { hubContract: '3.0' }),
      ]),
    ).toEqual([
      '0.6.0 drops hub contract 1.9, and Behind still reports 1.9: upgrade Behind first.',
      '0.6.0 does not serve hub contract 3.0, which Ahead reports: wait for a hub release that does.',
    ]);
  });

  it('holds for a site it cannot reach, whatever that site last said', () => {
    expect(
      findSiteBlockers(release(), [site('Far', { reach: 'unreachable' })]),
    ).toEqual([
      'The hub cannot reach Far, so it cannot tell whether 0.6.0 still serves it: bring Far back first.',
    ]);
  });

  it('holds for a site it has not read yet', () => {
    expect(
      findSiteBlockers(release(), [site('New', { reach: 'unchecked' })]),
    ).toEqual([
      'The hub has not read New yet, so it cannot tell whether 0.6.0 still serves it.',
    ]);
  });

  it('holds when the release does not say what it serves, unless the hub has no sites', () => {
    expect(findSiteBlockers(release(null), [site('North')])).toEqual([
      '0.6.0 does not say which hub contracts it serves, so the hub cannot tell which sites it would lock out.',
    ]);
    expect(findSiteBlockers(release(null), [])).toEqual([]);
  });
});

describe('findSiteCheck', () => {
  const EARLIER = '2026-12-26T15:50:00.000Z';
  const LATER = '2026-12-26T15:53:00.000Z';

  it('is nothing when no site holds the release up', () => {
    expect(
      findSiteCheck(release(), [site('North', { checkedAt: EARLIER })]),
    ).toBeNull();
  });

  it('is nothing when the release itself is what cannot be judged', () => {
    expect(
      findSiteCheck(release(null), [site('North', { checkedAt: EARLIER })]),
    ).toBeNull();
  });

  it('says when the sites in the way were checked, by the one longest ago', () => {
    expect(
      findSiteCheck(release(), [
        site('North', { checkedAt: '2026-12-26T15:00:00.000Z' }),
        site('Taldain', { hubContract: '1.0', checkedAt: LATER }),
        site('Far field', { reach: 'unreachable', checkedAt: EARLIER }),
      ]),
    ).toEqual({ checkedAt: EARLIER });
  });

  it('names no time while one in the way has never been read', () => {
    expect(
      findSiteCheck(release(), [
        site('Taldain', { hubContract: '1.0', checkedAt: LATER }),
        site('Far field', { reach: 'unchecked' }),
      ]),
    ).toEqual({ checkedAt: null });
  });
});
