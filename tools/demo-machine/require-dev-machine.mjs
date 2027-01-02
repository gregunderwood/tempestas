// tools/demo-machine/require-dev-machine.mjs <machine>
// Exits non-zero, saying why, unless the named machine is a dev machine by ptah's rule, the one a demo is held to, and not the one this runs on.

import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const REFUSAL_PREFIX = 'refusing to purge:';
const USAGE =
  'Usage: tools/with-ptah.sh node tools/demo-machine/require-dev-machine.mjs <machine>';
const DEV_MACHINE_RULE = 'ptah/showcase/dev-box-rule.mjs';
const PROJECT_CONFIG = 'ptah/config';

// An ES import ignores NODE_PATH, where tools/with-ptah.sh links ptah, but require's resolver honours it.
async function importPtahModule(specifier) {
  const modulePath = createRequire(import.meta.url).resolve(specifier);
  return import(pathToFileURL(modulePath).href);
}

function refuse(refusal) {
  console.error(`${REFUSAL_PREFIX} ${refusal}`);
  process.exit(1);
}

const machine = process.argv[2];
if (!machine) {
  console.error(USAGE);
  process.exit(2);
}

const { isLoopbackName } = await importPtahModule(PROJECT_CONFIG);
const { describeProjectBoxRefusal, readBoxName } =
  await importPtahModule(DEV_MACHINE_RULE);
const address = `http://${machine}`;
if (isLoopbackName(readBoxName(address))) {
  refuse(
    `${machine} is this machine, which a demo reaches only through a tunnel to a dev machine.`,
  );
}
const refusal = await describeProjectBoxRefusal(address, REPO_ROOT);
if (refusal) refuse(refusal);
