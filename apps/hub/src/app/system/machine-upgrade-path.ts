import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  HTTP_CONFLICT,
  RequestRefusal,
  createDpkgStatusReader,
  describeUpgradeUnit,
  findInstalledField,
  findInstalledVersion,
  isPackagePresent,
  leaveUpgradeRequest,
  parseUpgradeOutcome,
  readWaitingUpgrade,
  refuseUpgradeAsUnavailable,
  requestMirrorSync,
  requireNoUpgradeUnderWay,
  requireUpgradeRequestFolder,
  takeBackUpgradeRequest,
} from '@tempestas/machine-upgrade';
import {
  ApiErrorCode,
  type HubUpgrader,
  type PendingUpgrade,
  type UpgradeOutcome,
  type UpgradeUnit,
} from '@tempestas/domain';
import {
  readReleaseSource,
  verifyWithGpgv,
  type ReleaseSourceReading,
} from '@tempestas/release-source';
import {
  UPGRADE_UNIT_PACKAGE,
  buildUpgradeRequestId,
  composeReleaseRequestLine,
  describeLightsOn,
  findLightsOn,
} from '@tempestas/system-upgrade';
import { HUB_APP } from './hub-package';
import type { HubSystemSettings } from './hub-system-settings';
import { readLocalDevices } from './local-controller';
import { UpgradePath, type HostReadiness } from './upgrade-path';

const SERVER_PACKAGE = 'tempestas-server';
const AGENT_PACKAGE = 'tempestas-agent';
// A unit without it would install any single package the hub named, so the hub's package keeps that unit's request folder shut.
const HUB_REQUESTS_FIELD = 'X-Tempestas-Hub-Requests';
const RELEASE_ONLY = 'release-only';

const CONTROLLER_CAUTION =
  'This machine also runs the controller, which the upgrade restarts with the hub. Its rules stop meanwhile, and an agent that waits longer than its dead-man puts its relays at their fail-safe levels. Relays on the controller’s own agent go to theirs while the agent restarts.';
const AGENT_CAUTION =
  'This machine also runs an agent, which the upgrade restarts. Its relays go to their fail-safe levels while it does.';

interface MachinePackages {
  unitVersion: string | null;
  doesUnitHoldHubToReleases: boolean;
  hasController: boolean;
  hasAgent: boolean;
}

/** The hub installed from its package: the machine's apt source, installed by tempestas-upgrade. */
export class MachineUpgradePath extends UpgradePath {
  readonly upgrader: HubUpgrader = 'tempestas-upgrade';
  readonly takenBackReason =
    'The upgrade unit did not take the request, so the hub took it back and nothing was installed. Check that tempestas-upgrade.path is running on this machine, then press Upgrade again.';
  private readonly readPackages: () => Promise<MachinePackages>;

  constructor(private readonly settings: HubSystemSettings) {
    super();
    this.readPackages = createDpkgStatusReader(
      settings.dpkgStatusFile,
      findMachinePackages,
    );
  }

  readReleaseSource(): Promise<ReleaseSourceReading> {
    return readReleaseSource({
      sourceFile: this.settings.aptSourceFile,
      architecture: this.settings.architecture,
      verifySignature: verifyWithGpgv(this.settings.archiveKeyring),
    });
  }

  async readUpgradeOutcome(): Promise<UpgradeOutcome | null> {
    return parseUpgradeOutcome(
      await readFile(this.settings.upgradeStatusFile, 'utf8'),
    );
  }

  readPendingUpgrade(): Promise<PendingUpgrade | null> {
    return readWaitingUpgrade(this.settings.upgradeRequestFolder);
  }

  async readHostReadiness(): Promise<HostReadiness> {
    const packages = await this.readPackages().catch(() => null);
    if (!packages) {
      return {
        refusals: [
          refuseUpgradeAsUnavailable(
            `The hub cannot read ${this.settings.dpkgStatusFile}, so it cannot tell what else this machine runs.`,
          ),
        ],
        caution: null,
        upgradeUnit: null,
      };
    }
    const upgradeUnit = describeUpgradeUnit(packages.unitVersion);
    const refusals = [
      this.findUnitRefusal(upgradeUnit, packages.doesUnitHoldHubToReleases),
      packages.hasController ? await this.findControllerRefusal() : null,
    ];
    return {
      refusals: refusals.filter(
        (refusal): refusal is RequestRefusal => refusal !== null,
      ),
      caution: describeCaution(packages),
      upgradeUnit,
    };
  }

  requestUpgrade(release: string, isUpgradeUnderWay: boolean): PendingUpgrade {
    const requestFolder = this.settings.upgradeRequestFolder;
    requireUpgradeRequestFolder(requestFolder);
    requireNoUpgradeUnderWay(requestFolder, isUpgradeUnderWay);
    const request = buildUpgradeRequestId(randomUUID());
    leaveUpgradeRequest({
      requestFolder,
      request,
      line: composeReleaseRequestLine({ request, release }),
      app: HUB_APP,
    });
    return { request, release };
  }

  takeBackRequest(leftBy: Date): boolean {
    return takeBackUpgradeRequest(this.settings.upgradeRequestFolder, leftBy);
  }

  requestSync(): void {
    requestMirrorSync(this.settings, HUB_APP);
  }

  private findUnitRefusal(
    unit: UpgradeUnit,
    doesUnitHoldHubToReleases: boolean,
  ): RequestRefusal | null {
    if (unit.version === null) {
      return refuseUpgradeAsUnavailable(
        'This machine has no upgrade unit to install a release. Install it with sudo apt install tempestas-upgrade.',
      );
    }
    if (unit.predatesReleaseRequests) {
      return new RequestRefusal(
        ApiErrorCode.UpgradeUnitTooOld,
        HTTP_CONFLICT,
        `This machine’s tempestas-upgrade ${unit.version} is older than release requests. Upgrade it first with sudo apt install tempestas-upgrade.`,
      );
    }
    if (!doesUnitHoldHubToReleases) {
      return new RequestRefusal(
        ApiErrorCode.UpgradeUnitTooOld,
        HTTP_CONFLICT,
        `This machine’s tempestas-upgrade ${unit.version} is too old to take a request from the hub. Upgrade it first with sudo apt install tempestas-upgrade.`,
      );
    }
    return null;
  }

  // The upgrade moves every tempestas package on the machine, so the controller's lights hold it up as they do on its own page.
  private async findControllerRefusal(): Promise<RequestRefusal | null> {
    const devices = await readLocalDevices(
      this.settings.localControllerUrl,
    ).catch(() => null);
    if (!devices) {
      return refuseUpgradeAsUnavailable(
        'This machine also runs the controller, which does not answer, so the hub cannot tell whether a light is on. Bring the controller back first.',
      );
    }
    const lightsOn = findLightsOn(devices);
    return lightsOn.length === 0
      ? null
      : new RequestRefusal(
          ApiErrorCode.UpgradeBlockedByLights,
          HTTP_CONFLICT,
          describeLightsOn(lightsOn),
        );
  }
}

function findMachinePackages(dpkgStatus: string): MachinePackages {
  return {
    unitVersion: findInstalledVersion(dpkgStatus, UPGRADE_UNIT_PACKAGE),
    doesUnitHoldHubToReleases:
      findInstalledField(
        dpkgStatus,
        UPGRADE_UNIT_PACKAGE,
        HUB_REQUESTS_FIELD,
      ) === RELEASE_ONLY,
    hasController: isPackagePresent(dpkgStatus, SERVER_PACKAGE),
    hasAgent: isPackagePresent(dpkgStatus, AGENT_PACKAGE),
  };
}

function describeCaution(packages: MachinePackages): string | null {
  if (packages.hasController) {
    return CONTROLLER_CAUTION;
  }
  return packages.hasAgent ? AGENT_CAUTION : null;
}
