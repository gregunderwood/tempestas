import {
  existsSync,
  lstatSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// The server and the hub each show a request the other left; the folder keeps everyone else out.
const REQUEST_FILE_MODE = 0o644;
const READ_ONLY_FILE_SYSTEM = 'EROFS';

export interface RequestToLeave {
  requestFolder: string;
  /** The one name the root unit watches for. */
  fileName: string;
  request: string;
  line: string;
}

/** Written beside the request and renamed onto it, so the root unit never reads half of one. */
export function leaveRequestFile(left: RequestToLeave): void {
  const partialFile = join(
    left.requestFolder,
    `.${left.fileName}-${left.request}`,
  );
  try {
    writeFileSync(partialFile, left.line, {
      flag: 'wx',
      mode: REQUEST_FILE_MODE,
    });
    renameSync(partialFile, join(left.requestFolder, left.fileName));
  } catch (error: unknown) {
    rmSync(partialFile, { force: true });
    throw error;
  }
}

export function isRequestWaiting(
  requestFolder: string,
  fileName: string,
): boolean {
  return existsSync(join(requestFolder, fileName));
}

/** Takes this app's own request back when it was left by then; false when it is gone, newer or another user's. */
export function takeBackRequestFile(
  requestFolder: string,
  fileName: string,
  leftBy: Date,
): boolean {
  const requestFile = join(requestFolder, fileName);
  try {
    const { mtime, uid } = statSync(requestFile);
    if (mtime > leftBy || uid !== process.getuid?.()) {
      return false;
    }
    rmSync(requestFile);
    return true;
  } catch {
    return false;
  }
}

/** Whether anything has the name, a link that points nowhere included. */
export function isPresent(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** What a systemd sandbox answers for a folder its unit may not write, or one made after the unit started. */
export function isReadOnlyFolder(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === READ_ONLY_FILE_SYSTEM;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
