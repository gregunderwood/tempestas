import {
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isIPv4 } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { ApiErrorCode, type SyncNowAccepted } from '@tempestas/domain';
import { readMirrorHost } from '@tempestas/release-source';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { SystemSettings } from './system-settings';
import { SYSTEM_CLOCK, SystemStatusService } from './system-status.service';

const REQUEST_FILE = 'request';
const PRIVATE_FILE_MODE = 0o600;
const READ_ONLY_FILE_SYSTEM = 'EROFS';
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

/** Leaves the request the mirror's root unit takes; the server starts nothing itself. */
@Injectable()
export class SyncNowService {
  constructor(
    private readonly settings: SystemSettings,
    private readonly systemStatus: SystemStatusService,
    @Inject(SYSTEM_CLOCK) private readonly clock: Clock,
  ) {}

  requestSync(): SyncNowAccepted {
    this.requireSourceOnThisBoxsMirror();
    const requestFolder = this.settings.syncRequestFolder;
    if (!existsSync(requestFolder)) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.SyncNowUnavailable,
        message: `This box runs no apt mirror that takes a Sync now: ${requestFolder} is missing.`,
      });
    }
    this.requireMirrorTurnedOn();
    if (existsSync(join(requestFolder, REQUEST_FILE))) {
      throw new ConflictException({
        code: ApiErrorCode.SyncAlreadyRequested,
        message: 'A Sync now already waits for the mirror to take it.',
      });
    }
    const requestedAt = this.clock.now();
    this.leaveRequest(requestFolder, randomUUID());
    this.systemStatus.noteSyncRequested(requestedAt);
    return { requestedAt: requestedAt.toISOString() };
  }

  // A joining box may run a mirror of its own, but apt there reads the leader's, which only the leader can sync.
  private requireSourceOnThisBoxsMirror(): void {
    const sourceFile = this.settings.aptSourceFile;
    const mirrorHost = readMirrorHost(readTextOrEmpty(sourceFile));
    if (mirrorHost === null) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.SyncNowUnavailable,
        message: `apt on this box reads no tempestas mirror, as ${sourceFile} names none, so Sync now has nothing to sync.`,
      });
    }
    if (!isThisBoxsAddress(mirrorHost)) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.SyncNowUnavailable,
        message: `apt on this box reads releases from the mirror on ${mirrorHost}, not its own: ask for Sync now on that box.`,
      });
    }
  }

  // A request left on a mirror turned off would wait for a sync that never starts.
  private requireMirrorTurnedOn(): void {
    const missingUnit = MIRROR_UNIT_LINKS.find(
      ({ link }) => !isPresent(join(this.settings.unitLinksFolder, link)),
    );
    if (missingUnit) {
      throw new ServiceUnavailableException({
        code: ApiErrorCode.SyncNowUnavailable,
        message: missingUnit.whenMissing,
      });
    }
  }

  // Written beside the request and renamed onto it, so the mirror's unit never reads half of one.
  private leaveRequest(requestFolder: string, requestId: string): void {
    const partialFile = join(requestFolder, `.${REQUEST_FILE}-${requestId}`);
    try {
      writeFileSync(partialFile, `${requestId}\n`, {
        flag: 'wx',
        mode: PRIVATE_FILE_MODE,
      });
      renameSync(partialFile, join(requestFolder, REQUEST_FILE));
    } catch (error: unknown) {
      rmSync(partialFile, { force: true });
      throw new ServiceUnavailableException({
        code: ApiErrorCode.SyncNowUnavailable,
        message: describeUnwritableFolder(requestFolder, error),
      });
    }
  }
}

// The link is what enabling records; where it points is not the server's to check.
function isPresent(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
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

// The server's sandbox sees a folder made after it started as read-only, until it restarts.
function describeUnwritableFolder(
  requestFolder: string,
  error: unknown,
): string {
  if ((error as NodeJS.ErrnoException).code === READ_ONLY_FILE_SYSTEM) {
    return `The server cannot write to ${requestFolder}, which the mirror made after the server started. Restart tempestas-server once.`;
  }
  return `The server cannot leave a Sync now in ${requestFolder}: ${describeError(error)}`;
}
