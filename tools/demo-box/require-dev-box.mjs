// tools/demo-box/require-dev-box.mjs <box>
// Exits non-zero, saying why, unless the box is a dev box by ptah's rule, the one a demo is held to.

import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const REFUSAL_PREFIX = 'refusing to purge:';
const USAGE =
  'Usage: tools/with-ptah.sh node tools/demo-box/require-dev-box.mjs <box>';
const DEV_BOX_RULE = 'ptah/showcase/dev-box-rule.mjs';

// An ES import ignores NODE_PATH, where tools/with-ptah.sh links ptah, but require's resolver honours it.
async function importDevBoxRule() {
  const rulePath = createRequire(import.meta.url).resolve(DEV_BOX_RULE);
  return import(pathToFileURL(rulePath).href);
}

const box = process.argv[2];
if (!box) {
  console.error(USAGE);
  process.exit(2);
}

const { describeProjectBoxRefusal } = await importDevBoxRule();
const refusal = await describeProjectBoxRefusal(`http://${box}`, REPO_ROOT);
if (refusal) {
  console.error(`${REFUSAL_PREFIX} ${refusal}`);
  process.exit(1);
}
