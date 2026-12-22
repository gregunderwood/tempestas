import {
  formatHubContract,
  HUB_CONTRACT,
  HUB_SERVED_CONTRACT_RANGE,
  isHubContractServed,
  parseHubContract,
  SITE_CONTEXT_HUB_CONTRACT,
  UNNUMBERED_HUB_CONTRACT,
} from './hub-contract';

describe('the hub–site contract', () => {
  it('serves the contract it speaks', () => {
    expect(isHubContractServed(HUB_CONTRACT, HUB_SERVED_CONTRACT_RANGE)).toBe(
      true,
    );
  });

  // Sites on a release from before the contract was numbered still have to open through the hub.
  it('serves a site that reports no contract', () => {
    const unnumbered = parseHubContract(UNNUMBERED_HUB_CONTRACT);
    expect(
      unnumbered !== null &&
        isHubContractServed(unnumbered, HUB_SERVED_CONTRACT_RANGE),
    ).toBe(true);
  });

  it('is at least the contract that added the site context', () => {
    expect(HUB_CONTRACT.major).toBe(SITE_CONTEXT_HUB_CONTRACT.major);
    expect(HUB_CONTRACT.minor).toBeGreaterThanOrEqual(
      SITE_CONTEXT_HUB_CONTRACT.minor,
    );
  });

  it('formats and parses major.minor', () => {
    expect(formatHubContract({ major: 1, minor: 4 })).toBe('1.4');
    expect(parseHubContract('1.4')).toEqual({ major: 1, minor: 4 });
  });

  it.each(['', '1', '1.4.2', 'v1.4', '1.x'])('refuses %j', (text) => {
    expect(parseHubContract(text)).toBeNull();
  });

  it.each([
    [{ major: 1, minor: 0 }, true],
    [{ major: 1, minor: 2 }, false],
    [{ major: 2, minor: 0 }, false],
    [{ major: 0, minor: 9 }, false],
  ])('decides whether %j falls in 1.0 to 1.1', (version, isServed) => {
    expect(
      isHubContractServed(version, {
        major: 1,
        oldestMinor: 0,
        newestMinor: 1,
      }),
    ).toBe(isServed);
  });
});
