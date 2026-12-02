import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readCapturePlan, selectEvidence } from './capture-plan.mjs';
import {
  RED_GREEN_KIND,
  buildProofItem,
  buildRedGreenManifestItems,
  isProofComplete,
  renderRedGreenComment,
  summarizeVitestReport,
} from './red-green-proof.mjs';

const VITEST_CONFIG_NAMES = [
  'vitest.config.ts',
  'vitest.config.mts',
  'vite.config.ts',
  'vite.config.mts',
];
const NAMED_SPECS_ID = 'named-specs';
const NAMED_SPECS_PROOF =
  'The named specs fail at the merge-base and pass at head.';
const LOG_LINES_SHOWN = 30;
const EXIT_NOT_PROVEN = 3;

const USAGE = `Usage, from tools/showcase/red-green.sh:
  red-green.mjs items (--pull-request <pr> | --plan <file> | <spec>...) --checkout <dir> --out <items.json>
  red-green.mjs run --items <items.json> --checkout <dir> --out <side.json> --log <file>
  red-green.mjs report --items <items.json> --base <side.json> --head <side.json>
                       --base-commit <sha> --head-commit <sha> --out-dir <dir> [--data-url <url>]`;

const COMMANDS = {
  items: writeItems,
  run: runSpecsInCheckout,
  report: writeReport,
};

const OPTIONS = {
  'pull-request': { type: 'string' },
  plan: { type: 'string' },
  checkout: { type: 'string' },
  out: { type: 'string' },
  items: { type: 'string' },
  log: { type: 'string' },
  base: { type: 'string' },
  head: { type: 'string' },
  'base-commit': { type: 'string' },
  'head-commit': { type: 'string' },
  'out-dir': { type: 'string' },
  'data-url': { type: 'string' },
};

async function writeItems(options, namedSpecs) {
  const items =
    namedSpecs.length > 0
      ? [{ id: NAMED_SPECS_ID, proves: NAMED_SPECS_PROOF, specs: namedSpecs }]
      : await readPlannedItems(options);
  const missingSpecs = items
    .flatMap((item) => item.specs)
    .filter((spec) => !existsSync(join(options.checkout, spec)));
  if (missingSpecs.length > 0) {
    throw new Error(`no such spec at head: ${missingSpecs.join(', ')}`);
  }
  writeJson(options.out, items);
}

async function readPlannedItems(options) {
  const plan = await readCapturePlan({
    pullRequest: options['pull-request'],
    planFile: options.plan,
  });
  const items = selectEvidence(plan, RED_GREEN_KIND).map((item) => ({
    id: item.id,
    proves: item.proves,
    specs: item.details.specs,
  }));
  if (items.length === 0) {
    throw new Error(
      `the plan for #${plan.issue} has no ${RED_GREEN_KIND} items; name the specs instead`,
    );
  }
  return items;
}

function runSpecsInCheckout(options) {
  const checkoutRoot = options.checkout;
  const specs = [
    ...new Set(readJson(options.items).flatMap((item) => item.specs)),
  ];
  const runsBySpec = {};
  for (const [projectRoot, projectSpecs] of groupByProject(
    checkoutRoot,
    specs,
  )) {
    Object.assign(
      runsBySpec,
      runVitest(checkoutRoot, projectRoot, projectSpecs, options.log),
    );
  }
  writeJson(options.out, runsBySpec);
}

function groupByProject(checkoutRoot, specs) {
  const specsByProject = new Map();
  for (const spec of specs) {
    const projectRoot = findProjectRoot(checkoutRoot, spec);
    specsByProject.set(projectRoot, [
      ...(specsByProject.get(projectRoot) ?? []),
      spec,
    ]);
  }
  return specsByProject;
}

function findProjectRoot(checkoutRoot, spec) {
  let folder = dirname(join(checkoutRoot, spec));
  while (folder.startsWith(checkoutRoot) && folder !== checkoutRoot) {
    if (existsSync(join(folder, 'project.json'))) return folder;
    folder = dirname(folder);
  }
  throw new Error(`${spec} is in no Nx project`);
}

function runVitest(checkoutRoot, projectRoot, specs, logFile) {
  const reportFile = join(dirname(logFile), `vitest-${Date.now()}.json`);
  const outcome = spawnSync(
    'npx',
    [
      '--no-install',
      'vitest',
      'run',
      '--config',
      findVitestConfig(projectRoot),
      '--reporter=json',
      `--outputFile=${reportFile}`,
      ...specs.map((spec) => relative(projectRoot, join(checkoutRoot, spec))),
    ],
    {
      cwd: projectRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NX_WORKSPACE_ROOT_PATH: checkoutRoot,
        NX_DAEMON: 'false',
      },
    },
  );
  writeFileSync(logFile, `${outcome.stdout ?? ''}${outcome.stderr ?? ''}`, {
    flag: 'a',
  });
  if (!existsSync(reportFile)) {
    throw new Error(
      `Vitest did not run in ${relative(checkoutRoot, projectRoot)}. The end of its output:\n${tailOf(logFile)}`,
    );
  }
  return summarizeVitestReport(readJson(reportFile), checkoutRoot);
}

function findVitestConfig(projectRoot) {
  const configName = VITEST_CONFIG_NAMES.find((name) =>
    existsSync(join(projectRoot, name)),
  );
  if (!configName) throw new Error(`${projectRoot} has no Vitest config`);
  return configName;
}

function writeReport(options) {
  const baseRuns = readJson(options.base);
  const headRuns = readJson(options.head);
  const proof = {
    base: options['base-commit'],
    head: options['head-commit'],
    capturedAt: new Date().toISOString(),
    items: readJson(options.items).map((item) =>
      buildProofItem(item, baseRuns, headRuns),
    ),
  };
  writeJson(join(options['out-dir'], 'red-green.json'), proof);
  writeFileSync(
    join(options['out-dir'], 'comment.md'),
    renderRedGreenComment(proof, { dataUrl: options['data-url'] }),
  );
  writeJson(
    join(options['out-dir'], 'manifest-items.json'),
    buildRedGreenManifestItems(proof, options['data-url']),
  );
  if (!isProofComplete(proof)) process.exitCode = EXIT_NOT_PROVEN;
}

function tailOf(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .slice(-LOG_LINES_SHOWN)
    .join('\n');
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

async function main() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    options: OPTIONS,
    allowPositionals: true,
  });
  const [commandName, ...namedSpecs] = positionals;
  const command = COMMANDS[commandName];
  if (!command) throw new Error(USAGE);
  await command(values, namedSpecs);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`red-green: ${error.message}`);
    process.exit(1);
  });
}
