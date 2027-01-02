import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HTTP_CONFLICT,
  HTTP_SERVICE_UNAVAILABLE,
  RequestRefusal,
  describeError,
  isRequestWaiting,
  leaveRequestFile,
  refuseUpgradeAsUnavailable,
  takeBackRequestFile,
} from '@tempestas/machine-upgrade';
import {
  ApiErrorCode,
  type AvailableRelease,
  type HubUpgrader,
  type PendingUpgrade,
  type UpgradeOutcome,
} from '@tempestas/domain';
import {
  readGithubRelease,
  verifyWithGpgv,
  type ReleaseSourceReading,
} from '@tempestas/release-source';
import type { HubSystemSettings } from './hub-system-settings';
import { parseNuwaStatus, readNuwaRequest, toReleaseTag } from './nuwa-status';
import { UpgradePath, type HostReadiness } from './upgrade-path';

export const NUWA_REQUEST_FILE = 'version';

/** The hub in a container: GitHub's published releases, installed by nuwa on the host. */
export class NuwaUpgradePath extends UpgradePath {
  readonly upgrader: HubUpgrader = 'nuwa';
  readonly takenBackReason =
    'The hub’s host did not take the request, so the hub took it back and nothing changed. Check that nuwa’s release request watcher is running on it, then press Upgrade again.';

  constructor(private readonly settings: HubSystemSettings) {
    super();
  }

  async readReleaseSource(): Promise<ReleaseSourceReading> {
    const { available, isHubStaged, problem } = await readGithubRelease({
      latestReleaseUrl: this.settings.latestReleaseUrl,
      architecture: this.settings.architecture,
      verifySignature: verifyWithGpgv(this.settings.archiveKeyring),
    });
    return {
      sourceUri: this.settings.latestReleaseUrl,
      available:
        available && !isHubStaged ? describeUnstaged(available) : available,
      problem,
      mirrorSync: null,
    };
  }

  async readUpgradeOutcome(): Promise<UpgradeOutcome | null> {
    return parseNuwaStatus(
      await readFile(this.settings.hostStatusFile, 'utf8'),
    );
  }

  async readPendingUpgrade(): Promise<PendingUpgrade | null> {
    const requestFile = join(
      this.settings.hostRequestFolder,
      NUWA_REQUEST_FILE,
    );
    const release = readNuwaRequest(await readFile(requestFile, 'utf8'));
    if (!release) {
      return null;
    }
    const leftAt = (await stat(requestFile)).mtime;
    return { request: null, release, requestedAt: leftAt.toISOString() };
  }

  async readHostReadiness(): Promise<HostReadiness> {
    const missingHost = this.findMissingHost();
    return {
      refusals: missingHost ? [missingHost] : [],
      caution: null,
      upgradeUnit: null,
    };
  }

  requestUpgrade(release: string, isUpgradeUnderWay: boolean): PendingUpgrade {
    const requestFolder = this.settings.hostRequestFolder;
    if (
      isUpgradeUnderWay ||
      isRequestWaiting(requestFolder, NUWA_REQUEST_FILE)
    ) {
      throw new RequestRefusal(
        ApiErrorCode.UpgradeAlreadyRequested,
        HTTP_CONFLICT,
        'The hub’s host already has a release to install.',
      );
    }
    try {
      leaveRequestFile({
        requestFolder,
        fileName: NUWA_REQUEST_FILE,
        request: randomUUID(),
        line: `${toReleaseTag(release)}\n`,
      });
    } catch (error: unknown) {
      throw refuseUpgradeAsUnavailable(
        `The hub cannot leave a release request in ${requestFolder}: ${describeError(error)}`,
      );
    }
    return { request: null, release };
  }

  takeBackRequest(leftBy: Date): boolean {
    return takeBackRequestFile(
      this.settings.hostRequestFolder,
      NUWA_REQUEST_FILE,
      leftBy,
    );
  }

  requestSync(): void {
    throw new RequestRefusal(
      ApiErrorCode.SyncNowUnavailable,
      HTTP_SERVICE_UNAVAILABLE,
      'This hub reads its releases from GitHub, so it has no mirror to sync.',
    );
  }

  private findMissingHost(): RequestRefusal | null {
    const requestFolder = this.settings.hostRequestFolder;
    return existsSync(requestFolder)
      ? null
      : refuseUpgradeAsUnavailable(
          `The hub’s host takes no release requests: ${requestFolder} is not mounted.`,
        );
  }
}

function describeUnstaged(release: AvailableRelease): AvailableRelease {
  return {
    ...release,
    notReadyReason: `${release.version} is published, but its hub images are not on the hub’s host yet, so it is not ready to install.`,
  };
}
