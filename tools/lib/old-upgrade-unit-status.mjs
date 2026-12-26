// status.json as v0.4.0's upgrade unit wrote it: one package's fields, kept empty from the first one it refused.
// Shared by the stand-in upgrade unit in its v0.4.0 mode and the showcase app left on that unit's refusal.
// Usage: node tools/lib/old-upgrade-unit-status.mjs refuse <status file> <request id>

import { renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const OLD_UNIT_REFUSAL = 'Only a tempestas package can be upgraded.';
const USAGE =
  'Usage: node tools/lib/old-upgrade-unit-status.mjs refuse <status file> <request id>';

export function writeOldUnitStatus(
  statusFile,
  {
    request,
    packageName,
    version,
    state,
    reason,
    previousVersion,
    installedVersion,
  },
) {
  const partial = `${statusFile}.new`;
  writeFileSync(
    partial,
    JSON.stringify({
      request,
      package: packageName ?? '',
      version: version ?? '',
      state,
      reason,
      previousVersion,
      installedVersion,
      updatedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  );
  renameSync(partial, statusFile);
}

// v0.4.0's unit read '<id> release <version>' as a package named release, which it refused.
export function writeOldUnitRefusal(statusFile, request) {
  writeOldUnitStatus(statusFile, {
    request,
    state: 'refused',
    reason: OLD_UNIT_REFUSAL,
    previousVersion: '',
    installedVersion: '',
  });
}

function isRunDirectly() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunDirectly()) {
  const [command, statusFile, request] = process.argv.slice(2);
  if (command !== 'refuse' || !statusFile || !request) {
    console.error(USAGE);
    process.exit(2);
  }
  writeOldUnitRefusal(statusFile, request);
}
