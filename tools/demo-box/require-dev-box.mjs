// tools/demo-box/require-dev-box.mjs <box>
// Exits non-zero, saying why, unless the box is a dev box by ptah's rule, the one a demo is held to, and is not this machine.

import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const REFUSAL_PREFIX = 'refusing to purge:';
const USAGE =
  'Usage: tools/with-ptah.sh node tools/demo-box/require-dev-box.mjs <box>';
const DEV_BOX_RULE = 'ptah/showcase/dev-box-rule.mjs';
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

const box = process.argv[2];
if (!box) {
  console.error(USAGE);
  process.exit(2);
}

const { isLoopbackName } = await importPtahModule(PROJECT_CONFIG);
const { describeProjectBoxRefusal, readBoxName } =
  await importPtahModule(DEV_BOX_RULE);
const address = `http://${box}`;
if (isLoopbackName(readBoxName(address))) {
  refuse(
    `${box} is this machine, which a demo reaches only through a tunnel to a dev box.`,
  );
}
const refusal = await describeProjectBoxRefusal(address, REPO_ROOT);
if (refusal) refuse(refusal);
