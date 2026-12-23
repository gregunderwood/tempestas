import type { PendingUpgrade } from '@tempestas/domain';

// The upgrade unit's own patterns, so the server never leaves a request the unit would refuse for its form.
export const RELEASE_VERSION_PATTERN =
  /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(-[0-9A-Za-z]{1,20}(\.[0-9A-Za-z]{1,20}){0,4})?$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

const REQUEST_ID_PREFIX = 'system-';
const RELEASE_WORD = 'release';

/** A release the upgrade unit takes the form of, such as `0.5.0` or `0.5.0-rc.1`; no v, no build part. */
export function isRequestableRelease(text: unknown): text is string {
  return typeof text === 'string' && RELEASE_VERSION_PATTERN.test(text);
}

export function buildUpgradeRequestId(uniquePart: string): string {
  return `${REQUEST_ID_PREFIX}${uniquePart}`;
}

/** The one line the upgrade unit reads: `<request id> release <release>`. */
export function composeReleaseRequestLine(request: PendingUpgrade): string {
  if (
    !REQUEST_ID_PATTERN.test(request.request) ||
    !isRequestableRelease(request.release)
  ) {
    throw new Error(
      `Not a release request the upgrade unit takes: ${request.request} ${request.release}`,
    );
  }
  return `${request.request} ${RELEASE_WORD} ${request.release}\n`;
}

/** A release request left in the unit's folder; null for a package request or anything else. */
export function readReleaseRequestLine(text: string): PendingUpgrade | null {
  const words = text.trim().split(' ');
  if (words.length !== 3 || words[1] !== RELEASE_WORD) {
    return null;
  }
  const [request, , release] = words;
  return REQUEST_ID_PATTERN.test(request) && isRequestableRelease(release)
    ? { request, release }
    : null;
}
