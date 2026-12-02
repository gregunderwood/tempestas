import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  API_EXAMPLES_KIND,
  buildApiManifestItems,
  buildCurlLine,
  combineSides,
  isAsExpected,
  listBracedLookups,
  pickApiErrorCode,
  redactPath,
  redactSecrets,
  renderApiExamplesComment,
  resolvePathBraces,
} from './api-examples.mjs';
import { readCapturePlan, selectEvidence } from './capture-plan.mjs';

const USAGE = `Usage, from tools/showcase/api-capture.sh:
  api-capture.mjs items (--pull-request <pr> | --plan <file>) --out <items.json>
  api-capture.mjs run --items <items.json> --port <port> --out <side.json>
  api-capture.mjs report --items <items.json> --before <side.json> --after <side.json>
                         --base-commit <sha> --head-commit <sha> --out-dir <dir> [--pull-request <pr>] [--data-url <url>]`;

const COMMANDS = {
  items: writePlannedItems,
  run: runRequestsOnServer,
  report: writeReport,
};

const OPTIONS = {
  'pull-request': { type: 'string' },
  plan: { type: 'string' },
  out: { type: 'string' },
  items: { type: 'string' },
  port: { type: 'string' },
  before: { type: 'string' },
  after: { type: 'string' },
  'base-commit': { type: 'string' },
  'head-commit': { type: 'string' },
  'out-dir': { type: 'string' },
  'data-url': { type: 'string' },
};

async function writePlannedItems(options) {
  const plan = await readCapturePlan({
    pullRequest: options['pull-request'],
    planFile: options.plan,
  });
  const items = selectEvidence(plan, API_EXAMPLES_KIND).map((item) => ({
    id: item.id,
    proves: item.proves,
    requests: item.details.requests,
  }));
  if (items.length === 0) {
    throw new Error(
      `the plan for #${plan.issue} has no ${API_EXAMPLES_KIND} items`,
    );
  }
  writeJson(options.out, items);
}

async function runRequestsOnServer(options) {
  const items = readJson(options.items);
  const apiOrigin = `http://127.0.0.1:${options.port}`;
  const side = [];
  for (const item of items) {
    const exchanges = [];
    for (const request of item.requests) {
      exchanges.push(await sendRequest(apiOrigin, request));
    }
    side.push(exchanges);
  }
  writeJson(options.out, side);
}

async function sendRequest(apiOrigin, request) {
  const resolvedPath = resolvePathBraces(
    request.path,
    await fetchBracedCollections(apiOrigin, request.path),
  );
  const response = await fetch(`${apiOrigin}${resolvedPath}`, {
    method: request.method,
    headers:
      request.body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
  });
  const responseBody = parseResponseText(await response.text());
  return {
    resolvedPath: redactPath(resolvedPath),
    curl: buildCurlLine(request.method, resolvedPath, request.body),
    status: response.status,
    errorCode: pickApiErrorCode(responseBody),
    response: redactSecrets(responseBody),
  };
}

async function fetchBracedCollections(apiOrigin, path) {
  const collectionsByName = {};
  for (const { collection } of listBracedLookups(path)) {
    collectionsByName[collection] = await fetchCollection(
      apiOrigin,
      collection,
    );
  }
  return collectionsByName;
}

// A side without the collection's route resolves nothing, so the braced text is used as it is.
async function fetchCollection(apiOrigin, collection) {
  const response = await fetch(`${apiOrigin}/api/${collection}`);
  if (!response.ok) return [];
  const entities = await response.json();
  return Array.isArray(entities) ? entities : [];
}

function parseResponseText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function writeReport(options) {
  const items = readJson(options.items);
  const capture = {
    pullRequest: parsePullRequest(options['pull-request']),
    base: options['base-commit'],
    head: options['head-commit'],
    capturedAt: new Date().toISOString(),
    items: combineSides(
      items,
      readJson(options.before),
      readJson(options.after),
    ),
  };
  writeJson(join(options['out-dir'], 'api.json'), capture);
  writeFileSync(
    join(options['out-dir'], 'comment.md'),
    renderApiExamplesComment(capture, { dataUrl: options['data-url'] }),
  );
  writeJson(
    join(options['out-dir'], 'manifest-items.json'),
    buildApiManifestItems(capture, options['data-url']),
  );
  warnAboutUnexpectedStatuses(capture);
}

function warnAboutUnexpectedStatuses(capture) {
  for (const item of capture.items) {
    for (const request of item.requests.filter(
      (candidate) => !isAsExpected(candidate),
    )) {
      console.warn(
        `warning: ${item.id}: ${request.name} answered ${request.after.status} at head, not ${request.expectStatus} as the plan expects`,
      );
    }
  }
}

function parsePullRequest(pullRequestArgument) {
  return /^\d+$/.test(pullRequestArgument ?? '')
    ? Number(pullRequestArgument)
    : null;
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
  const command = COMMANDS[positionals[0]];
  if (!command || positionals.length !== 1) throw new Error(USAGE);
  await command(values);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`api-capture: ${error.message}`);
    process.exit(1);
  });
}
