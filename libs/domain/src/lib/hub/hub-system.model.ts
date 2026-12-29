import type { ReleaseStatus } from '../system/release-status.model';

/** Who installs a hub's releases: the box's own upgrade unit, or nuwa on a container host. */
export const HUB_UPGRADERS = ['tempestas-upgrade', 'nuwa'] as const;

export type HubUpgrader = (typeof HUB_UPGRADERS)[number];

/** What this hub runs, what it can move to, and why it may not yet; only the owner is told. */
export interface HubSystemStatus {
  upgrader: HubUpgrader;
  /** Null until the release source has been read once. */
  release: ReleaseStatus | null;
  /** Why the offered release cannot be installed now, one sentence each; empty when it can. */
  blockers: string[];
  /** What else on the box an upgrade restarts; null when only the hub. */
  caution: string | null;
}
