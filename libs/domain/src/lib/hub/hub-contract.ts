/** Semver for what the hub and a site's leader share: a major changes it, a minor only adds to it. See docs/Infrastructure/Hub.md. */
export const HUB_CONTRACT_MAJOR = 1;
export const HUB_CONTRACT_MINOR = 1;

/** The oldest minor this hub still serves; raised only once no site reports it. */
export const HUB_OLDEST_SERVED_MINOR = 0;

/** A leader whose health report has no hubContract runs a release from before the contract was numbered. */
export const UNNUMBERED_HUB_CONTRACT = { major: 1, minor: 0 } as const;

/** The contract that added `/.hub/context` and `hubContract` in the leader's health report. */
export const SITE_CONTEXT_HUB_CONTRACT = { major: 1, minor: 1 } as const;

export interface HubContractVersion {
  major: number;
  minor: number;
}

/** The minors this hub serves fully, within one major; a newer minor only adds what this hub lacks. */
export interface HubContractRange {
  major: number;
  oldestMinor: number;
  newestMinor: number;
}

export const HUB_CONTRACT: HubContractVersion = {
  major: HUB_CONTRACT_MAJOR,
  minor: HUB_CONTRACT_MINOR,
};

export const HUB_SERVED_CONTRACT_RANGE: HubContractRange = {
  major: HUB_CONTRACT_MAJOR,
  oldestMinor: HUB_OLDEST_SERVED_MINOR,
  newestMinor: HUB_CONTRACT_MINOR,
};

export function formatHubContract(version: HubContractVersion): string {
  return `${version.major}.${version.minor}`;
}

export function parseHubContract(text: string): HubContractVersion | null {
  const match = /^(\d+)\.(\d+)$/.exec(text);
  if (!match) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/** A site on a newer minor is served too: its dashboard feature-detects what the hub lacks. */
export function isHubContractServed(
  version: HubContractVersion,
  range: HubContractRange,
): boolean {
  return version.major === range.major && version.minor >= range.oldestMinor;
}
