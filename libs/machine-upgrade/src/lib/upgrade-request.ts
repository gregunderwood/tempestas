import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApiErrorCode, type PendingUpgrade } from '@tempestas/domain';
import { readReleaseRequestLine } from '@tempestas/system-upgrade';
import {
  describeError,
  isReadOnlyFolder,
  isRequestWaiting,
  leaveRequestFile,
  takeBackRequestFile,
} from './request-file';
import {
  HTTP_CONFLICT,
  RequestRefusal,
  refuseUpgradeAsUnavailable,
} from './request-refusal';
import type { RequestingApp } from './requesting-app';

export const UPGRADE_REQUEST_FILE = 'request';

export interface UpgradeRequestToLeave {
  requestFolder: string;
  request: string;
  line: string;
  app: RequestingApp;
}

/** Throws without a folder for the request: no tempestas-upgrade is installed to take it. */
export function requireUpgradeRequestFolder(requestFolder: string): void {
  if (!existsSync(requestFolder)) {
    throw refuseUpgradeAsUnavailable(
      `This machine has no upgrade unit to take the request: ${requestFolder} is missing. Install tempestas-upgrade.`,
    );
  }
}

// One at a time, as the unit runs them: a second would wait behind the first and then move the machine again.
export function requireNoUpgradeUnderWay(
  requestFolder: string,
  isUpgradeInstalling: boolean,
): void {
  if (isRequestWaiting(requestFolder, UPGRADE_REQUEST_FILE)) {
    throw new RequestRefusal(
      ApiErrorCode.UpgradeAlreadyRequested,
      HTTP_CONFLICT,
      'An upgrade already waits for the upgrade unit to take it.',
    );
  }
  if (isUpgradeInstalling) {
    throw new RequestRefusal(
      ApiErrorCode.UpgradeAlreadyRequested,
      HTTP_CONFLICT,
      'The upgrade unit is installing an upgrade now.',
    );
  }
}

export function leaveUpgradeRequest(left: UpgradeRequestToLeave): void {
  try {
    leaveRequestFile({ ...left, fileName: UPGRADE_REQUEST_FILE });
  } catch (error: unknown) {
    throw refuseUpgradeAsUnavailable(describeUnwritableFolder(left, error));
  }
}

export function takeBackUpgradeRequest(
  requestFolder: string,
  leftBy: Date,
): boolean {
  return takeBackRequestFile(requestFolder, UPGRADE_REQUEST_FILE, leftBy);
}

/** The release request waiting for the unit; null when none does. */
export async function readWaitingUpgrade(
  requestFolder: string,
): Promise<PendingUpgrade | null> {
  const requestFile = join(requestFolder, UPGRADE_REQUEST_FILE);
  const waiting = readReleaseRequestLine(await readFile(requestFile, 'utf8'));
  if (!waiting) {
    return null;
  }
  const leftAt = (await stat(requestFile)).mtime;
  return { ...waiting, requestedAt: leftAt.toISOString() };
}

// The app's sandbox lets it write this one folder outside its state; an older unit file does not.
function describeUnwritableFolder(
  { requestFolder, app }: UpgradeRequestToLeave,
  error: unknown,
): string {
  if (isReadOnlyFolder(error)) {
    return `${app.name}'s sandbox does not let it write to ${requestFolder}. Reinstall ${app.packageName} so its unit allows it, then restart it.`;
  }
  return `${app.name} cannot leave an upgrade request in ${requestFolder}: ${describeError(error)}`;
}
