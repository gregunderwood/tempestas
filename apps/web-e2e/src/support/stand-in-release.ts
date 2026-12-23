import type { StackApi } from './stack';

const NEXT_RELEASE_PATH = '/stand-in/next-release';

/** Moves tools/e2e-stack.sh's stand-in source to its next release, with a Sync now so the server reads it within seconds. */
export async function offerNextRelease(stackApi: StackApi): Promise<void> {
  const releaseSource = process.env['E2E_STACK_RELEASE_SOURCE_URL'];
  if (!releaseSource) {
    throw new Error('tools/e2e-stack.sh passes E2E_STACK_RELEASE_SOURCE_URL');
  }
  // 409 when an earlier spec left one waiting, which the stand-in has no mirror to take.
  await stackApi.postIgnoringStatus('/api/system/sync-now');
  await fetch(`${releaseSource}${NEXT_RELEASE_PATH}`, { method: 'POST' });
}
