import type { StackApi } from './stack';

const SERVE_RELEASE_PATH = '/stand-in/serve/';
const OLD_UPGRADE_UNIT_PATH = '/stand-in/old-upgrade-unit';

function readReleaseSource(): string {
  const releaseSource = process.env['E2E_STACK_RELEASE_SOURCE_URL'];
  if (!releaseSource) {
    throw new Error('tools/e2e-stack.sh passes E2E_STACK_RELEASE_SOURCE_URL');
  }
  return releaseSource;
}

async function askReleaseSource(path: string): Promise<void> {
  const response = await fetch(`${readReleaseSource()}${path}`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(
      `The stand-in release source answered ${path} with ${response.status}`,
    );
  }
}

// 409 when an earlier spec left one waiting, which the stand-in has no mirror to take.
async function syncNow(stackApi: StackApi): Promise<void> {
  await stackApi.postIgnoringStatus('/api/system/sync-now');
}

/** Has tools/e2e-stack.sh's stand-in source serve one of its releases, with a Sync now so the server reads it within seconds. */
export async function offerRelease(
  stackApi: StackApi,
  release: string,
): Promise<void> {
  await syncNow(stackApi);
  await askReleaseSource(`${SERVE_RELEASE_PATH}${release}`);
}

/** Puts v0.4.0's upgrade unit back in the stand-in machine's dpkg status, as apt --allow-downgrades would on a real machine. */
export async function putBackOldUpgradeUnit(): Promise<void> {
  await askReleaseSource(OLD_UPGRADE_UNIT_PATH);
}
