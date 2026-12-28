import {
  UNNUMBERED_HUB_CONTRACT,
  formatHubContract,
  isHubContractServed,
  parseHubContract,
  type AvailableRelease,
  type HubContractRange,
  type HubSite,
} from '@tempestas/domain';

export type GuardedSite = Pick<HubSite, 'displayName' | 'status'>;

/** Why the release would leave a site's dashboard unopenable, or why that cannot be ruled out; empty when every site is safe. */
export function findSiteBlockers(
  release: AvailableRelease,
  sites: readonly GuardedSite[],
): string[] {
  const range = release.hubContractRange;
  if (sites.length === 0) {
    return [];
  }
  if (!range) {
    return [
      `${release.version} does not say which hub contracts it serves, so the hub cannot tell which sites it would lock out.`,
    ];
  }
  return sites
    .map((site) => findSiteBlocker(release.version, range, site))
    .filter((blocker): blocker is string => blocker !== null);
}

function findSiteBlocker(
  version: string,
  range: HubContractRange,
  { displayName, status }: GuardedSite,
): string | null {
  if (status.reach === 'unchecked') {
    return `The hub has not read ${displayName} yet, so it cannot tell whether ${version} still serves it.`;
  }
  if (status.reach === 'unreachable') {
    return `The hub cannot reach ${displayName}, so it cannot tell whether ${version} still serves it: bring ${displayName} back first.`;
  }
  const contract =
    parseHubContract(status.hubContract ?? '') ?? UNNUMBERED_HUB_CONTRACT;
  if (isHubContractServed(contract, range)) {
    return null;
  }
  const reported = formatHubContract(contract);
  return contract.major > range.major
    ? `${version} does not serve hub contract ${reported}, which ${displayName} reports: wait for a hub release that does.`
    : `${version} drops hub contract ${reported}, and ${displayName} still reports ${reported}: upgrade ${displayName} first.`;
}
