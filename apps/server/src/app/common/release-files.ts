import { join } from 'node:path';
import { readReleaseFile as readFileInRelease } from '@tempestas/box-upgrade';

export { PRODUCT_VERSION_FILE, RELEASE_ID_FILE } from '@tempestas/box-upgrade';

// Written into each release beside server/ by tools/deploy.sh; absent when run from a checkout.
const RELEASE_DIRECTORY = join(__dirname, '..');

export function readReleaseFile(
  fileName: string,
  releaseDirectory = RELEASE_DIRECTORY,
): string | null {
  return readFileInRelease(releaseDirectory, fileName);
}
