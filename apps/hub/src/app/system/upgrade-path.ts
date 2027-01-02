import type { RequestRefusal } from '@tempestas/machine-upgrade';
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
  /** What the owner reads when a request nobody took is taken back. */
  abstract readonly takenBackReason: string;
  abstract readReleaseSource(): Promise<ReleaseSourceReading>;
  abstract readUpgradeOutcome(): Promise<UpgradeOutcome | null>;
  abstract readPendingUpgrade(): Promise<PendingUpgrade | null>;
  abstract readHostReadiness(): Promise<HostReadiness>;
  /** Leaves the request without awaiting anything, so two presses at once cannot both find the folder empty. */
  abstract requestUpgrade(
    release: string,
    isUpgradeUnderWay: boolean,
  ): PendingUpgrade;
  /** Removes the hub's own request if it was left by then and still waits; false when it was not there to remove. */
  abstract takeBackRequest(leftBy: Date): boolean;
  abstract requestSync(): void;
}
