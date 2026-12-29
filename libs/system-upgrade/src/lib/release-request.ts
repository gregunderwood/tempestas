import type { PendingUpgrade } from '@tempestas/domain';

// The upgrade unit's own patterns, so the server never leaves a request the unit would refuse for its form.
export const RELEASE_VERSION_PATTERN =
  /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}(-[0-9A-Za-z]{1,20}(\.[0-9A-Za-z]{1,20}){0,4})?$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
// A tempestas Debian version: no epoch, no revision, and no trailing + or -, which apt would read as install or remove.
const PACKAGE_VERSION_PATTERN = /^[0-9]([A-Za-z0-9.+~]{0,98}[A-Za-z0-9.~])?$/;

const REQUEST_ID_PREFIX = 'system-';
const UNIT_STEP_SUFFIX = '-unit';
const RELEASE_WORD = 'release';
export const UPGRADE_UNIT_PACKAGE = 'tempestas-upgrade';

/** The first tempestas-upgrade, in dpkg's form, that takes a release request; the packages' Depends name it too. */
export const FIRST_UNIT_WITH_RELEASE_REQUESTS = '0.5.0~rc.1';

/** What a unit older than release requests says to one: it reads `release` as a package it may not install. */
export const UNIT_PREDATES_RELEASE_REQUESTS_REASON =
  'Only a tempestas package can be upgraded.';

/** A release request the upgrade unit takes, which always carries an id. */
export interface ReleaseRequest extends PendingUpgrade {
  request: string;
}

/** The one-package request that upgrades the unit before a release request it would refuse. */
export interface UnitStepRequest {
  request: string;
  version: string;
}

/** A release the upgrade unit takes the form of, such as `0.5.0` or `0.5.0-rc.1`; no v, no build part. */
export function isRequestableRelease(text: unknown): text is string {
  return typeof text === 'string' && RELEASE_VERSION_PATTERN.test(text);
}

export function buildUpgradeRequestId(uniquePart: string): string {
  return `${REQUEST_ID_PREFIX}${uniquePart}`;
}

/** The unit step's id, beside its release request's, so status.json ties the two together. */
export function buildUnitStepRequestId(releaseRequest: string): string {
  return `${releaseRequest}${UNIT_STEP_SUFFIX}`;
}

export function isRequestablePackageVersion(text: unknown): text is string {
  return typeof text === 'string' && PACKAGE_VERSION_PATTERN.test(text);
}

/** The line every upgrade unit takes, the oldest too: `<request id> tempestas-upgrade <version>`. */
export function composeUnitStepRequestLine(step: UnitStepRequest): string {
  if (
    !REQUEST_ID_PATTERN.test(step.request) ||
    !isRequestablePackageVersion(step.version)
  ) {
    throw new Error(
      `Not a unit step the upgrade unit takes: ${step.request} ${step.version}`,
    );
  }
  return `${step.request} ${UPGRADE_UNIT_PACKAGE} ${step.version}\n`;
}

/** The one line the upgrade unit reads: `<request id> release <release>`. */
export function composeReleaseRequestLine(request: ReleaseRequest): string {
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
export function readReleaseRequestLine(text: string): ReleaseRequest | null {
  const words = text.trim().split(' ');
  if (words.length !== 3 || words[1] !== RELEASE_WORD) {
    return null;
  }
  const [request, , release] = words;
  return REQUEST_ID_PATTERN.test(request) && isRequestableRelease(release)
    ? { request, release }
    : null;
}
