import type { ReleaseStatus } from '../system/release-status.model';

/** Who installs a hub's releases: the machine's own upgrade unit, or nuwa on a container host. */
export const HUB_UPGRADERS = ['tempestas-upgrade', 'nuwa'] as const;

export type HubUpgrader = (typeof HUB_UPGRADERS)[number];

/** The hub's last look at the sites that hold a release up. */
export interface HubSiteCheck {
  /** ISO-8601; null when one of them has never been read. */
  checkedAt: string | null;
}

/** What this hub runs, what it can move to, and why it may not yet; only the owner is told. */
export interface HubSystemStatus {
  upgrader: HubUpgrader;
  /** Null until the release source has been read once. */
  release: ReleaseStatus | null;
  /** Why the offered release cannot be installed now, one sentence each; empty when it can. */
  blockers: string[];
  /** Null when no blocker is about a site, so looking at the sites again would clear nothing. */
  siteCheck: HubSiteCheck | null;
  /** What else on the machine an upgrade restarts; null when only the hub. */
  caution: string | null;
}
