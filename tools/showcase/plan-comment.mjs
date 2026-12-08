import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PLAN_MARKER,
  assertValidPlan,
  findPlanComment,
  parsePlanComment,
  renderPlanComment,
} from './showcase-plan.mjs';
import { findUnknownRoutes, readKnownRoutes } from './known-routes.mjs';
import {
  findUnknownScenarios,
  listKnownScenarioNames,
} from './sandbox-scenarios.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAXIMUM_GH_OUTPUT_BYTES = 64 * 1024 * 1024;

const USAGE = `Usage:
  plan-comment.mjs check <plan.json>             validate, and warn about pages, routes and scenarios this checkout lacks
  plan-comment.mjs render <plan.json>            print the comment the plan becomes
  plan-comment.mjs post <issue> <plan.json>      post the plan on the issue, or update its plan comment
  plan-comment.mjs read <issue>                  print the issue's plan as JSON`;

const COMMANDS = {
  check: { argumentCount: 1, run: checkPlanFile },
  render: { argumentCount: 1, run: renderPlanFile },
  post: { argumentCount: 2, run: postPlanFile },
  read: { argumentCount: 1, run: printIssuePlan },
};

export function parseArguments(commandLine) {
  const [commandName, ...commandArguments] = commandLine;
  const command = COMMANDS[commandName];
  if (!command || commandArguments.length !== command.argumentCount) {
    throw new Error(USAGE);
  }
  return { command, commandArguments };
}

export async function publishPlan(issueNumber, plan, issueComments) {
  if (plan.issue !== issueNumber) {
    throw new Error(`the plan is for #${plan.issue}, not #${issueNumber}`);
  }
  const body = renderPlanComment(plan);
  const existingComment = findPlanComment(
    await issueComments.list(issueNumber),
  );
  if (existingComment) {
    await issueComments.update(existingComment.id, body);
    return { action: 'updated', commentId: existingComment.id };
  }
  const createdComment = await issueComments.create(issueNumber, body);
  return { action: 'posted', commentId: createdComment.id };
}

export async function fetchPlan(
  issueNumber,
  issueComments = gitHubIssueComments,
) {
  const planComment = findPlanComment(await issueComments.list(issueNumber));
  if (!planComment) {
    throw new Error(
      `#${issueNumber} has no comment starting with ${PLAN_MARKER}`,
    );
  }
  return parsePlanComment(planComment.body);
}

export const gitHubIssueComments = {
  list: async (issueNumber) =>
    readGitHubLines([
      'api',
      '--paginate',
      `repos/{owner}/{repo}/issues/${issueNumber}/comments`,
      '--jq',
      '.[] | {id, body} | @json',
    ]),
  create: async (issueNumber, body) =>
    callGitHub(
      [
        'api',
        '-X',
        'POST',
        `repos/{owner}/{repo}/issues/${issueNumber}/comments`,
        '--input',
        '-',
      ],
      { body },
    ),
  update: async (commentId, body) =>
    callGitHub(
      [
        'api',
        '-X',
        'PATCH',
        `repos/{owner}/{repo}/issues/comments/${commentId}`,
        '--input',
        '-',
      ],
      { body },
    ),
};

function callGitHub(ghArguments, requestBody) {
  return JSON.parse(runGitHub(ghArguments, requestBody));
}

// One JSON value per line, because --paginate prints each page's array separately.
function readGitHubLines(ghArguments) {
  return runGitHub(ghArguments)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
}

function runGitHub(ghArguments, requestBody) {
  return execFileSync('gh', ghArguments, {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    input: requestBody === undefined ? undefined : JSON.stringify(requestBody),
    maxBuffer: MAXIMUM_GH_OUTPUT_BYTES,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
}

function readPlanFile(planFile) {
  return assertValidPlan(parsePlanFile(planFile));
}

function parsePlanFile(planFile) {
  try {
    return JSON.parse(readFileSync(planFile, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${planFile} as JSON: ${error.message}`);
  }
}

function checkPlanFile(planFile) {
  const plan = readPlanFile(planFile);
  const warnings = [
    ...findUnknownRoutes(plan, readKnownRoutes(REPOSITORY_ROOT)),
    ...findUnknownScenarios(plan, listKnownScenarioNames()),
  ];
  for (const warning of warnings) {
    console.warn(`warning: ${warning}. Fine only if the issue adds it.`);
  }
  console.log(`The plan for #${plan.issue} is valid.`);
}

function renderPlanFile(planFile) {
  process.stdout.write(renderPlanComment(readPlanFile(planFile)));
}

async function postPlanFile(issueArgument, planFile) {
  const issueNumber = parseIssueNumber(issueArgument);
  const outcome = await publishPlan(
    issueNumber,
    readPlanFile(planFile),
    gitHubIssueComments,
  );
  console.log(
    `The plan was ${outcome.action} on #${issueNumber}, as comment ${outcome.commentId}.`,
  );
}

async function printIssuePlan(issueArgument) {
  const plan = await fetchPlan(parseIssueNumber(issueArgument));
  console.log(JSON.stringify(plan, null, 2));
}

function parseIssueNumber(issueArgument) {
  const issueNumber = Number(issueArgument);
  if (!Number.isInteger(issueNumber) || issueNumber < 1) {
    throw new Error(`"${issueArgument}" is not an issue number`);
  }
  return issueNumber;
}

async function main() {
  const { command, commandArguments } = parseArguments(process.argv.slice(2));
  await command.run(...commandArguments);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`plan-comment: ${error.message}`);
    process.exit(1);
  });
}
