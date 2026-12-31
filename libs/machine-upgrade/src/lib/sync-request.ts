import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ApiErrorCode } from '@tempestas/domain';
import { readMirrorHost } from '@tempestas/release-source';
import type { MachineSettings } from './machine-settings';
import {
  describeError,
  isPresent,
  isReadOnlyFolder,
  isRequestWaiting,
  leaveRequestFile,
} from './request-file';
import {
  HTTP_CONFLICT,
  HTTP_SERVICE_UNAVAILABLE,
  RequestRefusal,
} from './request-refusal';
import type { RequestingApp } from './requesting-app';
import { isThisMachinesAddress } from './this-machine';

const SYNC_REQUEST_FILE = 'request';

export const MIRROR_SYNC_TIMER_LINK =
  'timers.target.wants/tempestas-mirror-sync.timer';
export const MIRROR_SYNC_WATCHER_LINK =
  'paths.target.wants/tempestas-mirror-sync-request.path';

// What `systemctl enable` leaves; turning the mirror off by hand takes them away.
const MIRROR_UNIT_LINKS = [
  {
    link: MIRROR_SYNC_TIMER_LINK,
    whenMissing:
      'The mirror on this machine is turned off, so Sync now starts nothing. Turn it back on with systemctl enable --now tempestas-mirror-sync.timer tempestas-mirror-http.service.',
  },
  {
    link: MIRROR_SYNC_WATCHER_LINK,
    whenMissing:
      'The mirror’s Sync now watcher is turned off on this machine, so nothing would take the request. Turn it back on with systemctl enable --now tempestas-mirror-sync-request.path.',
  },
];

type SyncSettings = Pick<
  MachineSettings,
  'aptSourceFile' | 'syncRequestFolder' | 'unitLinksFolder'
>;

/** Leaves the request the mirror's root unit takes; the app starts nothing itself. */
export function requestMirrorSync(
  settings: SyncSettings,
  app: RequestingApp,
): void {
  requireSourceOnThisMachinesMirror(settings.aptSourceFile);
  const requestFolder = settings.syncRequestFolder;
  if (!existsSync(requestFolder)) {
    throw refuseAsUnavailable(
      `This machine runs no apt mirror that takes a Sync now: ${requestFolder} is missing.`,
    );
  }
  requireMirrorTurnedOn(settings.unitLinksFolder);
  if (isRequestWaiting(requestFolder, SYNC_REQUEST_FILE)) {
    throw new RequestRefusal(
      ApiErrorCode.SyncAlreadyRequested,
      HTTP_CONFLICT,
      'A Sync now already waits for the mirror to take it.',
    );
  }
  leaveSyncRequest(requestFolder, app);
}

// A joining machine may run a mirror of its own, but apt there reads the leader's, which only the leader can sync.
function requireSourceOnThisMachinesMirror(sourceFile: string): void {
  const mirrorHost = readMirrorHost(readTextOrEmpty(sourceFile));
  if (mirrorHost === null) {
    throw refuseAsUnavailable(
      `apt on this machine reads no tempestas mirror, as ${sourceFile} names none, so Sync now has nothing to sync.`,
    );
  }
  if (!isThisMachinesAddress(mirrorHost)) {
    throw refuseAsUnavailable(
      `apt on this machine reads releases from the mirror on ${mirrorHost}, not its own: ask for Sync now there.`,
    );
  }
}

// A request left on a mirror turned off would wait for a sync that never starts.
function requireMirrorTurnedOn(unitLinksFolder: string): void {
  const missingUnit = MIRROR_UNIT_LINKS.find(
    ({ link }) => !isPresent(join(unitLinksFolder, link)),
  );
  if (missingUnit) {
    throw refuseAsUnavailable(missingUnit.whenMissing);
  }
}

function leaveSyncRequest(requestFolder: string, app: RequestingApp): void {
  const request = randomUUID();
  try {
    leaveRequestFile({
      requestFolder,
      fileName: SYNC_REQUEST_FILE,
      request,
      line: `${request}\n`,
    });
  } catch (error: unknown) {
    throw refuseAsUnavailable(
      describeUnwritableFolder(requestFolder, app, error),
    );
  }
}

function refuseAsUnavailable(message: string): RequestRefusal {
  return new RequestRefusal(
    ApiErrorCode.SyncNowUnavailable,
    HTTP_SERVICE_UNAVAILABLE,
    message,
  );
}

function readTextOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// The app's sandbox sees a folder made after it started as read-only, until it restarts.
function describeUnwritableFolder(
  requestFolder: string,
  app: RequestingApp,
  error: unknown,
): string {
  if (isReadOnlyFolder(error)) {
    const appInSentence = app.name.charAt(0).toLowerCase() + app.name.slice(1);
    return `${app.name} cannot write to ${requestFolder}, which the mirror made after ${appInSentence} started. Restart ${app.packageName} once.`;
  }
  return `${app.name} cannot leave a Sync now in ${requestFolder}: ${describeError(error)}`;
}
