import { join } from 'node:path';
import { readReleaseFile as readFileInRelease } from '@tempestas/machine-upgrade';

export {
  PRODUCT_VERSION_FILE,
  RELEASE_ID_FILE,
} from '@tempestas/machine-upgrade';

// Written into each release beside server/ by tools/deploy.sh; absent when run from a checkout.
const RELEASE_DIRECTORY = join(__dirname, '..');

export function readReleaseFile(
  fileName: string,
  releaseDirectory = RELEASE_DIRECTORY,
): string | null {
  return readFileInRelease(releaseDirectory, fileName);
}
