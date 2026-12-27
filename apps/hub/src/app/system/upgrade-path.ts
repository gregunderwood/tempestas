import type { RequestRefusal } from '@tempestas/box-upgrade';
import type {
  HubUpgrader,
  PendingUpgrade,
  UpgradeOutcome,
  UpgradeUnit,
} from '@tempestas/domain';
import type { ReleaseSourceReading } from '@tempestas/release-source';

/** Whether the machine the hub runs on can take an upgrade now. */
export interface HostReadiness {
  refusals: RequestRefusal[];
  caution: string | null;
  upgradeUnit: UpgradeUnit | null;
}

/** Where a hub's releases come from and who installs them; the hub itself installs nothing. */
export abstract class UpgradePath {
  abstract readonly upgrader: HubUpgrader;
  abstract readReleaseSource(): Promise<ReleaseSourceReading>;
  abstract readUpgradeOutcome(): Promise<UpgradeOutcome | null>;
  abstract readPendingUpgrade(): Promise<PendingUpgrade | null>;
  abstract readHostReadiness(): Promise<HostReadiness>;
  /** Leaves the request without awaiting anything, so two presses at once cannot both find the folder empty. */
  abstract requestUpgrade(
    release: string,
    isUpgradeInstalling: boolean,
  ): PendingUpgrade;
  abstract requestSync(): void;
}
