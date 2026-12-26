import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ApiErrorCode,
  type PendingUpgrade,
  type UnitFirstUpgrade,
  type UpgradeAccepted,
} from '@tempestas/domain';
import {
  UPGRADE_UNIT_PACKAGE,
  buildUnitStepRequestId,
  buildUpgradeRequestId,
  composeReleaseRequestLine,
  composeUnitStepRequestLine,
  describeLightsOn,
  findLightsOn,
  isRequestablePackageVersion,
  isRequestableRelease,
  isUpgradeRunning,
} from '@tempestas/system-upgrade';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { DevicesService } from '../devices/devices.service';
import {
  describeUpgradeUnit,
  type InstalledVersionReader,
} from './dpkg-status';
import { SystemSettings } from './system-settings';
import {
  SYSTEM_CLOCK,
  SystemStatusService,
  TICK_MILLISECONDS,
  UPGRADE_OUTCOME_READER,
  UPGRADE_UNIT_READER,
  type UpgradeOutcomeReader,
} from './system-status.service';

export const UPGRADE_REQUEST_FILE = 'request';
const PRIVATE_FILE_MODE = 0o600;
const READ_ONLY_FILE_SYSTEM = 'EROFS';

/** Leaves the requests the root upgrade unit takes; the server installs and restarts nothing itself. */
@Injectable()
export class UpgradeRequestService {
  private readonly logger = new Logger(UpgradeRequestService.name);
  private isContinuing = false;

  constructor(
    private readonly settings: SystemSettings,
    private readonly systemStatus: SystemStatusService,
    private readonly devices: DevicesService,
    @Inject(SYSTEM_CLOCK) private readonly clock: Clock,
    @Inject(UPGRADE_OUTCOME_READER)
    private readonly readUpgradeOutcome: UpgradeOutcomeReader,
    @Inject(UPGRADE_UNIT_READER)
    private readonly readUnitVersion: InstalledVersionReader,
  ) {}

  async requestUpgrade(
    release: string,
    shouldUpgradeUnitFirst = false,
  ): Promise<UpgradeAccepted> {
    requireRequestableRelease(release);
    await this.requireLightsOff();
    const isUpgradeInstalling = await this.isUpgradeInstalling();
    const isUnitFirst = await this.isUnitStepNeeded(shouldUpgradeUnitFirst);
    // No await from here on, so two requests at once cannot both find the folder empty.
    const unitVersion = isUnitFirst
      ? this.requireUnitVersionFor(release)
      : null;
    const requestFolder = this.requireRequestFolder();
    requireNoUpgradeUnderWay(requestFolder, isUpgradeInstalling);
    const requestedAt = this.clock.now();
    const pending: PendingUpgrade = {
      request: buildUpgradeRequestId(randomUUID()),
      release,
    };
    const unitFirst = unitVersion
      ? buildUnitFirstUpgrade(pending, unitVersion)
      : null;
    leaveRequest(
      requestFolder,
      pending.request,
      unitFirst
        ? composeUnitStepLine(unitFirst)
        : composeReleaseRequestLine(pending),
    );
    this.systemStatus.noteUnitFirstUpgrade(unitFirst);
    void this.systemStatus.refresh();
    return {
      ...pending,
      requestedAt: requestedAt.toISOString(),
      unitRequest: unitFirst?.unitRequest ?? null,
    };
  }

  /** Once the unit step installs, leaves the release request it waited for, checking the lights again first. */
  @Interval(TICK_MILLISECONDS)
  async continueUnitFirstUpgrade(): Promise<void> {
    const unitFirst = this.systemStatus.findUnitFirstUpgrade();
    if (this.isContinuing || !unitFirst || !isAwaitingUnitStep(unitFirst)) {
      return;
    }
    this.isContinuing = true;
    try {
      await this.continueAfterUnitStep(unitFirst);
    } catch (error: unknown) {
      this.holdUnitFirstUpgrade(unitFirst, describeRefusal(error));
    } finally {
      this.isContinuing = false;
    }
  }

  private async continueAfterUnitStep(
    unitFirst: UnitFirstUpgrade,
  ): Promise<void> {
    const outcome = await this.readUpgradeOutcome().catch(() => null);
    if (outcome?.request !== unitFirst.unitRequest) {
      return;
    }
    if (outcome.state === 'refused' || outcome.state === 'failed') {
      this.forgetUnitFirstUpgrade(unitFirst);
      return;
    }
    if (outcome.state !== 'installed') {
      return;
    }
    await this.requireLightsOff();
    // No await from here on, as in requestUpgrade; a press since then has replaced this upgrade.
    if (this.systemStatus.findUnitFirstUpgrade() !== unitFirst) {
      return;
    }
    const requestFolder = this.requireRequestFolder();
    requireNoUpgradeUnderWay(requestFolder, false);
    leaveRequest(
      requestFolder,
      unitFirst.request,
      composeReleaseRequestLine(unitFirst),
    );
    this.systemStatus.noteUnitFirstUpgrade({
      ...unitFirst,
      isReleaseRequested: true,
    });
    void this.systemStatus.refresh();
  }

  private forgetUnitFirstUpgrade(unitFirst: UnitFirstUpgrade): void {
    if (this.systemStatus.findUnitFirstUpgrade() === unitFirst) {
      this.systemStatus.noteUnitFirstUpgrade(null);
    }
    void this.systemStatus.refresh();
  }

  private holdUnitFirstUpgrade(
    unitFirst: UnitFirstUpgrade,
    heldReason: string,
  ): void {
    if (this.systemStatus.findUnitFirstUpgrade() !== unitFirst) {
      return;
    }
    this.logger.warn(
      `The upgrade unit was upgraded, but ${unitFirst.release} was not asked for: ${heldReason}`,
    );
    this.systemStatus.noteUnitFirstUpgrade({ ...unitFirst, heldReason });
    void this.systemStatus.refresh();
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

  // The version dpkg reads decides; only an unreadable one leaves it to the page, which asks after an old unit's refusal.
  private async isUnitStepNeeded(
    shouldUpgradeUnitFirst: boolean,
  ): Promise<boolean> {
    const version = await this.readUnitVersion().catch(() => null);
    if (version === null) {
      return shouldUpgradeUnitFirst;
    }
    return describeUpgradeUnit(version).predatesReleaseRequests;
  }

  // Only the offered release's unit is known, and a unit from a newer release would refuse an older one as going back.
  private requireUnitVersionFor(release: string): string {
    const available = this.systemStatus.findReleaseStatus()?.available;
    if (available?.version !== release) {
      throw new ConflictException({
        code: ApiErrorCode.UpgradeUnitTooOld,
        message: `This box's upgrade unit predates release requests, so it can move only to the release its source offers, ${available?.version ?? 'which is not known yet'}, not ${release}.`,
      });
    }
    const unitVersion = available.packages.find(
      (offered) => offered.name === UPGRADE_UNIT_PACKAGE,
    )?.version;
    if (!isRequestablePackageVersion(unitVersion)) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.UpgradeUnavailable,
        message: `This box's upgrade unit predates release requests, and its source lists no ${UPGRADE_UNIT_PACKAGE} for ${release} to upgrade it with.`,
      });
    }
    return unitVersion;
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

function buildUnitFirstUpgrade(
  pending: PendingUpgrade,
  unitVersion: string,
): UnitFirstUpgrade {
  return {
    ...pending,
    unitRequest: buildUnitStepRequestId(pending.request),
    unitVersion,
    heldReason: null,
    isReleaseRequested: false,
  };
}

function isAwaitingUnitStep(unitFirst: UnitFirstUpgrade): boolean {
  return unitFirst.heldReason === null && !unitFirst.isReleaseRequested;
}

function composeUnitStepLine(unitFirst: UnitFirstUpgrade): string {
  return composeUnitStepRequestLine({
    request: unitFirst.unitRequest,
    version: unitFirst.unitVersion,
  });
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
function leaveRequest(
  requestFolder: string,
  request: string,
  line: string,
): void {
  const partialFile = join(
    requestFolder,
    `.${UPGRADE_REQUEST_FILE}-${request}`,
  );
  try {
    writeFileSync(partialFile, line, { flag: 'wx', mode: PRIVATE_FILE_MODE });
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

// A guard's own words, such as the lights', say why the release was not asked for.
function describeRefusal(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse() as { message?: unknown };
    if (typeof body.message === 'string') {
      return body.message;
    }
  }
  return describeError(error);
}
