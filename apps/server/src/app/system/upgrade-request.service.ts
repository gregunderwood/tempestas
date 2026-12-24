import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ApiErrorCode,
  type PendingUpgrade,
  type UpgradeAccepted,
} from '@tempestas/domain';
import {
  buildUpgradeRequestId,
  composeReleaseRequestLine,
  describeLightsOn,
  findLightsOn,
  isRequestableRelease,
  isUpgradeRunning,
} from '@tempestas/system-upgrade';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { DevicesService } from '../devices/devices.service';
import { SystemSettings } from './system-settings';
import {
  SYSTEM_CLOCK,
  SystemStatusService,
  UPGRADE_OUTCOME_READER,
  type UpgradeOutcomeReader,
} from './system-status.service';

export const UPGRADE_REQUEST_FILE = 'request';
const PRIVATE_FILE_MODE = 0o600;
const READ_ONLY_FILE_SYSTEM = 'EROFS';

/** Leaves the release request the root upgrade unit takes; the server installs and restarts nothing itself. */
@Injectable()
export class UpgradeRequestService {
  constructor(
    private readonly settings: SystemSettings,
    private readonly systemStatus: SystemStatusService,
    private readonly devices: DevicesService,
    @Inject(SYSTEM_CLOCK) private readonly clock: Clock,
    @Inject(UPGRADE_OUTCOME_READER)
    private readonly readUpgradeOutcome: UpgradeOutcomeReader,
  ) {}

  async requestUpgrade(release: string): Promise<UpgradeAccepted> {
    requireRequestableRelease(release);
    await this.requireLightsOff();
    const isUpgradeInstalling = await this.isUpgradeInstalling();
    // No await from here on, so two requests at once cannot both find the folder empty.
    const requestFolder = this.requireRequestFolder();
    requireNoUpgradeUnderWay(requestFolder, isUpgradeInstalling);
    const requestedAt = this.clock.now();
    const pending: PendingUpgrade = {
      request: buildUpgradeRequestId(randomUUID()),
      release,
    };
    leaveRequest(requestFolder, pending);
    void this.systemStatus.refresh();
    return { ...pending, requestedAt: requestedAt.toISOString() };
  }

  // On the server, at the request, so a page that missed a push still cannot drop a lamp out.
  private async requireLightsOff(): Promise<void> {
    const lightsOn = findLightsOn(await this.devices.findAll());
    if (lightsOn.length > 0) {
      throw new ConflictException({
        code: ApiErrorCode.UpgradeBlockedByLights,
        message: describeLightsOn(lightsOn),
      });
    }
  }

  private async isUpgradeInstalling(): Promise<boolean> {
    const outcome = await this.readUpgradeOutcome().catch(() => null);
    return isUpgradeRunning(outcome, this.clock.now().getTime());
  }

  private requireRequestFolder(): string {
    const requestFolder = this.settings.upgradeRequestFolder;
    if (!existsSync(requestFolder)) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.UpgradeUnavailable,
        message: `This box has no upgrade unit to take the request: ${requestFolder} is missing. Install tempestas-upgrade.`,
      });
    }
    return requestFolder;
  }
}

function requireRequestableRelease(release: string): void {
  if (!isRequestableRelease(release)) {
    throw new BadRequestException({
      code: ApiErrorCode.ValidationFailed,
      message: 'release must be a release version, such as 0.5.0 or 0.5.0-rc.1',
    });
  }
}

// One at a time, as the unit runs them: a second would wait behind the first and then move the box again.
function requireNoUpgradeUnderWay(
  requestFolder: string,
  isUpgradeInstalling: boolean,
): void {
  if (existsSync(join(requestFolder, UPGRADE_REQUEST_FILE))) {
    throw new ConflictException({
      code: ApiErrorCode.UpgradeAlreadyRequested,
      message: 'An upgrade already waits for the upgrade unit to take it.',
    });
  }
  if (isUpgradeInstalling) {
    throw new ConflictException({
      code: ApiErrorCode.UpgradeAlreadyRequested,
      message: 'The upgrade unit is installing an upgrade now.',
    });
  }
}

// Written beside the request and renamed onto it, so the unit never reads half of one.
function leaveRequest(requestFolder: string, pending: PendingUpgrade): void {
  const partialFile = join(
    requestFolder,
    `.${UPGRADE_REQUEST_FILE}-${pending.request}`,
  );
  try {
    writeFileSync(partialFile, composeReleaseRequestLine(pending), {
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
    });
    renameSync(partialFile, join(requestFolder, UPGRADE_REQUEST_FILE));
  } catch (error: unknown) {
    rmSync(partialFile, { force: true });
    throw new ServiceUnavailableException({
      code: ApiErrorCode.UpgradeUnavailable,
      message: describeUnwritableFolder(requestFolder, error),
    });
  }
}

// The server's sandbox lets it write this one folder outside its state; an older unit file does not.
function describeUnwritableFolder(
  requestFolder: string,
  error: unknown,
): string {
  if ((error as NodeJS.ErrnoException).code === READ_ONLY_FILE_SYSTEM) {
    return `The server's sandbox does not let it write to ${requestFolder}. Reinstall tempestas-server so its unit allows it, then restart it.`;
  }
  return `The server cannot leave an upgrade request in ${requestFolder}: ${describeError(error)}`;
}
