import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { ApiErrorCode } from '@tempestas/domain';
import { readMirrorHost } from '@tempestas/release-source';
import type { BoxSettings } from './box-settings';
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

const SYNC_REQUEST_FILE = 'request';
const LOOPBACK_NAMES = new Set(['localhost', '::1']);
const LOOPBACK_IPV4_PREFIX = '127.';

export const MIRROR_SYNC_TIMER_LINK =
  'timers.target.wants/tempestas-mirror-sync.timer';
export const MIRROR_SYNC_WATCHER_LINK =
  'paths.target.wants/tempestas-mirror-sync-request.path';

// What `systemctl enable` leaves; turning the mirror off by hand takes them away.
const MIRROR_UNIT_LINKS = [
  {
    link: MIRROR_SYNC_TIMER_LINK,
    whenMissing:
      'The mirror on this box is turned off, so Sync now starts nothing. Turn it back on with systemctl enable --now tempestas-mirror-sync.timer tempestas-mirror-http.service.',
  },
  {
    link: MIRROR_SYNC_WATCHER_LINK,
    whenMissing:
      'The mirror’s Sync now watcher is turned off on this box, so nothing would take the request. Turn it back on with systemctl enable --now tempestas-mirror-sync-request.path.',
  },
];

type SyncSettings = Pick<
  BoxSettings,
  'aptSourceFile' | 'syncRequestFolder' | 'unitLinksFolder'
>;

/** Leaves the request the mirror's root unit takes; the app starts nothing itself. */
export function requestMirrorSync(
  settings: SyncSettings,
  app: RequestingApp,
): void {
  requireSourceOnThisBoxsMirror(settings.aptSourceFile);
  const requestFolder = settings.syncRequestFolder;
  if (!existsSync(requestFolder)) {
    throw refuseAsUnavailable(
      `This box runs no apt mirror that takes a Sync now: ${requestFolder} is missing.`,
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

// A joining box may run a mirror of its own, but apt there reads the leader's, which only the leader can sync.
function requireSourceOnThisBoxsMirror(sourceFile: string): void {
  const mirrorHost = readMirrorHost(readTextOrEmpty(sourceFile));
  if (mirrorHost === null) {
    throw refuseAsUnavailable(
      `apt on this box reads no tempestas mirror, as ${sourceFile} names none, so Sync now has nothing to sync.`,
    );
  }
  if (!isThisBoxsAddress(mirrorHost)) {
    throw refuseAsUnavailable(
      `apt on this box reads releases from the mirror on ${mirrorHost}, not its own: ask for Sync now on that box.`,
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

function isThisBoxsAddress(host: string): boolean {
  const name = host.toLowerCase();
  return (
    LOOPBACK_NAMES.has(name) ||
    (isIPv4(name) && name.startsWith(LOOPBACK_IPV4_PREFIX)) ||
    name === hostname().toLowerCase() ||
    listThisBoxsAddresses().includes(name)
  );
}

function listThisBoxsAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .map((address) => address.address.toLowerCase());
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
