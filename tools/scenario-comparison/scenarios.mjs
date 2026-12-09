import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { listKnownScenarioNames } from './sandbox-scenarios.mjs';
import {
  SCENARIO_COMPARISON_KIND,
  SIDES,
  buildComparison,
  buildScenarioManifestItems,
  findZoneBands,
  hasEveryScenarioPassedAtHead,
  hasEveryScenarioPlayedAtHead,
  renderScenariosComment,
  summarizeSide,
} from './scenario-comparison.mjs';

const NAMED_SCENARIOS_ID = 'named-scenarios';
const NAMED_SCENARIOS_PROOF =
  'The named scenarios, played on the merge-base and at head.';
const RUN_RECORD_FILE = 'run.json';
const EXIT_FAILS_AT_HEAD = 4;
const EXIT_NOT_EVIDENCE = 3;

const USAGE = `Usage, from tools/scenario-comparison/compare.sh:
  scenarios.mjs items (--pull-request <pr> | --plan <file> | <scenario>...) --out <items.json>
  scenarios.mjs names --items <items.json>
  scenarios.mjs side --scenario <name> --label base|head --commit <sha> --exit-code <n> --seconds <n>
                     --site <snapshot.jsonl.gz> --out <side.json> [--report-dir <dir>]
  scenarios.mjs report --items <items.json> --sides-dir <dir> --base-commit <sha> --head-commit <sha>
                       --out-dir <dir> [--data-url <url> --media-url <url>]`;

const COMMANDS = {
  items: writeItems,
  names: printScenarioNames,
  side: writeSide,
  report: writeReport,
};

const OPTIONS = {
  'pull-request': { type: 'string' },
  plan: { type: 'string' },
  out: { type: 'string' },
  items: { type: 'string' },
  scenario: { type: 'string' },
  label: { type: 'string' },
  commit: { type: 'string' },
  'exit-code': { type: 'string' },
  seconds: { type: 'string' },
  site: { type: 'string' },
  'report-dir': { type: 'string' },
  'sides-dir': { type: 'string' },
  'base-commit': { type: 'string' },
  'head-commit': { type: 'string' },
  'out-dir': { type: 'string' },
  'data-url': { type: 'string' },
  'media-url': { type: 'string' },
};

async function writeItems(options, namedScenarios) {
  const items =
    namedScenarios.length > 0
      ? [
          {
            id: NAMED_SCENARIOS_ID,
            proves: NAMED_SCENARIOS_PROOF,
            scenarios: namedScenarios,
          },
        ]
      : await readPlannedItems(options);
  refuseUnknownScenarios(items);
  writeJson(options.out, items);
}

// ptah is installed per machine rather than in the repo, so compare.sh says where.
async function importCapturePlan() {
  const toolsRoot = process.env['PTAH_TOOLS_ROOT'];
  if (!toolsRoot)
    throw new Error('PTAH_TOOLS_ROOT must name the installed ptah');
  return import(
    pathToFileURL(join(toolsRoot, 'tools/showcase/capture-plan.mjs')).href
  );
}

async function readPlannedItems(options) {
  const { readCapturePlan, selectEvidence } = await importCapturePlan();
  const plan = await readCapturePlan({
    pullRequest: options['pull-request'],
    planFile: options.plan,
  });
  const items = selectEvidence(plan, SCENARIO_COMPARISON_KIND).map((item) => ({
    id: item.id,
    proves: item.proves,
    scenarios: item.details.scenarios,
  }));
  if (items.length === 0) {
    throw new Error(
      `the plan for #${plan.issue} has no ${SCENARIO_COMPARISON_KIND} items; name the scenarios instead`,
    );
  }
  return items;
}

function refuseUnknownScenarios(items) {
  const knownNames = listKnownScenarioNames();
  const unknownNames = items
    .flatMap((item) => item.scenarios)
    .filter((name) => !knownNames.includes(name));
  if (unknownNames.length > 0) {
    throw new Error(
      `no such scenario at head: ${unknownNames.join(', ')}. tools/sandbox/scenarios has ${knownNames.join(', ')}`,
    );
  }
}

export function listDistinctScenarios(items) {
  return [...new Set(items.flatMap((item) => item.scenarios))];
}

function printScenarioNames(options) {
  for (const scenario of listDistinctScenarios(readJson(options.items))) {
    console.log(scenario);
  }
}

function writeSide(options) {
  const reportDir = options['report-dir'] ?? '';
  const runRecordPath = join(reportDir, RUN_RECORD_FILE);
  const runRecord =
    reportDir !== '' && existsSync(runRecordPath)
      ? readJson(runRecordPath)
      : null;
  writeJson(
    options.out,
    summarizeSide({
      scenario: options.scenario,
      label: options.label,
      commit: options.commit,
      exitCode: Number(options['exit-code']),
      seconds: Number(options.seconds),
      runRecord,
      zoneBands: findZoneBands(readSnapshotRows(options.site)),
    }),
  );
}

export function readSnapshotRows(snapshotPath) {
  return gunzipSync(readFileSync(snapshotPath))
    .toString('utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function writeReport(options) {
  const items = readJson(options.items);
  const comparison = buildComparison({
    items,
    sidesByScenario: readSidesByScenario(options['sides-dir'], items),
    baseCommit: options['base-commit'],
    headCommit: options['head-commit'],
    capturedAt: new Date().toISOString(),
  });
  const links = {
    dataUrl: options['data-url'],
    mediaUrl: options['media-url'],
  };
  const outDir = options['out-dir'];
  writeJson(join(outDir, 'scenarios.json'), comparison);
  writeFileSync(
    join(outDir, 'comment.md'),
    renderScenariosComment(comparison, links),
  );
  writeJson(
    join(outDir, 'manifest-items.json'),
    buildScenarioManifestItems(comparison, links),
  );
  if (!hasEveryScenarioPlayedAtHead(comparison)) {
    process.exitCode = EXIT_NOT_EVIDENCE;
  } else if (!hasEveryScenarioPassedAtHead(comparison)) {
    process.exitCode = EXIT_FAILS_AT_HEAD;
  }
}

/** Each side's file is `<scenario>-<label>.json`, as tools/scenario-comparison/compare.sh writes it. */
function readSidesByScenario(sidesDir, items) {
  const sideFiles = new Set(readdirSync(sidesDir));
  return Object.fromEntries(
    listDistinctScenarios(items).map((scenario) => [
      scenario,
      Object.fromEntries(
        SIDES.map((label) => {
          const fileName = `${scenario}-${label}.json`;
          if (!sideFiles.has(fileName)) {
            throw new Error(`no ${label} run of ${scenario} in ${sidesDir}`);
          }
          return [label, readJson(join(sidesDir, fileName))];
        }),
      ),
    ]),
  );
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
  const [commandName, ...namedScenarios] = positionals;
  const command = COMMANDS[commandName];
  if (!command) throw new Error(USAGE);
  await command(values, namedScenarios);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`scenarios: ${error.message}`);
    process.exit(1);
  });
}
