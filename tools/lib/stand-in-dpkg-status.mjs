// The stand-in machine's dpkg status, which lists only tempestas-upgrade: the server reads its version, the stand-in unit its mode.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export const UPGRADE_UNIT_PACKAGE = 'tempestas-upgrade';
const HUB_REQUESTS_LINE = 'X-Tempestas-Hub-Requests: release-only';
const VERSION_LINE = /^Version: (\S+)$/m;
// v0.4.0's unit and older read '<id> release <version>' as a package named release; 0.5.0~rc.1 was the first to take one.
const UNITS_BEFORE_RELEASE_REQUESTS = /^0\.[0-4]\.[0-9]+([+~].*)?$/;

export function writeUnitVersion(statusFile, version) {
  const partial = `${statusFile}.new`;
  writeFileSync(
    partial,
    [
      `Package: ${UPGRADE_UNIT_PACKAGE}`,
      'Status: install ok installed',
      'Architecture: all',
      `Version: ${version}`,
      ...(doesUnitPredateReleaseRequests(version) ? [] : [HUB_REQUESTS_LINE]),
      '',
    ].join('\n'),
  );
  renameSync(partial, statusFile);
}

export function readUnitVersion(statusFile) {
  return VERSION_LINE.exec(readFileSync(statusFile, 'utf8'))?.[1] ?? null;
}

export function doesUnitPredateReleaseRequests(version) {
  return version !== null && UNITS_BEFORE_RELEASE_REQUESTS.test(version);
}

// A release tag's pre-release - becomes ~ in a package version, as tools/lib/debian-version.sh makes it.
export function toDebianVersion(release) {
  return release.replaceAll('-', '~');
}
