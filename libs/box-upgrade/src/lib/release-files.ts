import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_ID_FILE = 'release-id';
export const PRODUCT_VERSION_FILE = 'product-version';

/** A file a package or a deploy writes beside the built app; null when it is absent, as when run from a checkout. */
export function readReleaseFile(
  releaseDirectory: string,
  fileName: string,
): string | null {
  const releaseFile = join(releaseDirectory, fileName);
  if (!existsSync(releaseFile)) {
    return null;
  }
  return readFileSync(releaseFile, 'utf8').trim() || null;
}
