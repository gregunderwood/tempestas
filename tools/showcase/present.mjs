import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findClosedIssue, readCapturePlan } from './capture-plan.mjs';
import { listDeckMedia, renderDeck } from './deck.mjs';
import { DECK_PAGE_FILE } from './deck-player.mjs';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import { fetchPlan, gitHubIssueComments } from './plan-comment.mjs';
import { describeReviewState } from './review-rounds.mjs';
import {
  NARRATION_FILE,
  applyNarration,
  readNarratedStoryboard,
  readNarration,
  warnOfOrphanedEdits,
} from './narration.mjs';
import { findVoicedClips } from './narration-audio.mjs';
import { manifestPath } from './showcase-manifest.mjs';
import { readChangedFilesSinceCapture } from './capture-changes.mjs';
import { buildStoryboard, shortenCommit } from './storyboard.mjs';

export const PRESENTATION_MARKER = '<!-- showcase-presentation -->';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SECONDS_PER_MINUTE = 60;
const EVIDENCE_DATA_FILES = ['data', 'chapters'];
const GATE_CHECK_NAME = 'gate';
const FRESH_OPTION = '--fresh';
const DRAFT_OPTION = '--draft';
const PLAN_OPTION = '--plan';
const CROPS_FOLDER = 'crops';
const SUCCESS = 'success';
const COMPLETED = 'completed';

const USAGE = `Usage, from tools/showcase/present.sh:
  present.mjs [gather] <pr> [--fresh] [--draft] [--plan <file>]
                                        check review has ended, the gate is green at head and head is pushed, then write the storyboard and render the deck page;
                                        --draft skips the review and gate checks for a look before review, and publish refuses what it builds
  present.mjs stale <pr> [--plan <file>]
                                        list the evidence that changed since its capture, with the commands that capture it again, at any point in review
  present.mjs render <pr>               render the deck page again from storyboard.json and narration.json
  present.mjs comment <pr> <deck url>   post or update the Presentation comment`;

const GATHER_COMMAND = 'gather';
const COMMANDS = {
  [GATHER_COMMAND]: {
    argumentCount: 1,
    options: [FRESH_OPTION, DRAFT_OPTION, PLAN_OPTION],
    run: gatherAndRender,
  },
  stale: { argumentCount: 1, options: [PLAN_OPTION], run: listStaleEvidence },
  render: { argumentCount: 1, options: [], run: renderFromStoryboard },
  comment: { argumentCount: 2, options: [], run: postPresentationComment },
};

export function parseArguments(commandLine) {
  const [commandName, ...commandArguments] = COMMANDS[commandLine[0]]
    ? commandLine
    : [GATHER_COMMAND, ...commandLine];
  const command = COMMANDS[commandName];
  const { planFile, remainingArguments } = takePlanFile(commandArguments);
  const options = remainingArguments.filter(isOption);
  if (planFile !== null) options.push(PLAN_OPTION);
  const [pullRequestArgument, ...rest] = remainingArguments.filter(
    (part) => !isOption(part),
  );
  const pullRequest = Number(pullRequestArgument);
  if (
    !Number.isInteger(pullRequest) ||
    pullRequest < 1 ||
    rest.length !== command.argumentCount - 1 ||
    options.some((option) => !command.options.includes(option))
  ) {
    throw new Error(USAGE);
  }
  return {
    command,
    pullRequest,
    rest,
    isFresh: options.includes(FRESH_OPTION),
    isDraft: options.includes(DRAFT_OPTION),
    planFile,
  };
}

// A PR that is only part of its issue closes nothing, so its plan is named as a file.
function takePlanFile(commandArguments) {
  const planPosition = commandArguments.indexOf(PLAN_OPTION);
  if (planPosition === -1) {
    return { planFile: null, remainingArguments: commandArguments };
  }
  const planFile = commandArguments[planPosition + 1];
  if (!planFile || isOption(planFile)) throw new Error(USAGE);
  return {
    planFile,
    remainingArguments: commandArguments.filter(
      (part, position) =>
        position !== planPosition && position !== planPosition + 1,
    ),
  };
}

function isOption(part) {
  return part.startsWith('--');
}

export function describePresentPaths(pullRequest) {
  const showcaseDir = dirname(manifestPath(pullRequest));
  const deckDir = join(showcaseDir, 'deck');
  return {
    storyboard: join(showcaseDir, 'storyboard.json'),
    narration: join(showcaseDir, NARRATION_FILE),
    deckDir,
    deckPage: join(deckDir, DECK_PAGE_FILE),
    cropsDir: join(deckDir, CROPS_FOLDER),
  };
}

export function describeHeadProblem({
  pullRequestHead,
  headBranch,
  localBranchCommit,
  currentBranch,
  hasUncommittedChanges,
}) {
  if (localBranchCommit && localBranchCommit !== pullRequestHead) {
    return `the local branch ${headBranch} is at ${shortenCommit(localBranchCommit)}, but the PR is at ${shortenCommit(pullRequestHead)}. Push it, or pull, first.`;
  }
  if (currentBranch === headBranch && hasUncommittedChanges) {
    return `${headBranch} is checked out here with uncommitted changes, so the deck would not show what is pushed. Commit and push them first.`;
  }
  return null;
}

export function findGateRun(checkRuns) {
  const gateRuns = checkRuns.filter((run) => run.name === GATE_CHECK_NAME);
  return gateRuns.sort((first, second) => second.id - first.id)[0] ?? null;
}

export function describeGateProblem(gateRun, headSha) {
  const head = shortenCommit(headSha);
  if (!gateRun) {
    return `no "${GATE_CHECK_NAME}" check has run at head ${head}. Wait for the Gate workflow, then present.`;
  }
  if (gateRun.status !== COMPLETED) {
    return `the gate is still running at head ${head}: ${gateRun.html_url}. Present once it passes.`;
  }
  if (gateRun.conclusion !== SUCCESS) {
    return `the gate ended ${gateRun.conclusion} at head ${head}: ${gateRun.html_url}. Fix it, then present.`;
  }
  return null;
}

export function describeGate(gateRun) {
  return {
    name: gateRun.name,
    commit: gateRun.head_sha,
    conclusion: gateRun.conclusion,
    url: gateRun.html_url,
  };
}

export function describeStoryboardProblem(
  existingStoryboard,
  headSha,
  isFresh,
) {
  if (!existingStoryboard || isFresh || existingStoryboard.isDraft) return null;
  const builtAt = shortenCommit(existingStoryboard.head);
  const sameHead =
    existingStoryboard.head === headSha
      ? 'at this same head'
      : `at ${builtAt}, before head ${shortenCommit(headSha)}`;
  return `storyboard.json is already built, ${sameHead}. Run present.sh publish --local to render the deck page from it, or present.sh <pr> --fresh to rebuild it from the evidence. Either way the words in ${NARRATION_FILE} are kept.`;
}

export function mediaFileName(url) {
  const pathParts = new URL(url).pathname.split('/').filter((part) => part);
  return pathParts.slice(-2).join('-');
}

export function renderPresentationComment(storyboard, deckUrl) {
  const source = storyboard.issue
    ? `the showcase plan on #${storyboard.issue} and the evidence on this PR`
    : 'the evidence on this PR';
  const lines = [
    PRESENTATION_MARKER,
    '## Presentation',
    '',
    `**[Open the deck](${deckUrl})**: ${storyboard.scenes.length + 1} slides with speaker notes that tell this PR's story for ${storyboard.audience}. Built at \`${shortenCommit(storyboard.head)}\` from ${source}, by the \`present\` skill.`,
    '',
    'The arrow keys or a swipe move between slides, N shows the speaker notes, and printing the page saves a PDF of one slide a page. A voiced deck can be heard with Listen on each slide, or with Play all, which reads it through.',
  ];
  if (storyboard.stale.length > 0) {
    lines.push(
      '',
      `Changed since capture and not recaptured: ${storyboard.stale.map((item) => `\`${item.id}\` at \`${shortenCommit(item.commit ?? 'unknown')}\``).join(', ')}.`,
    );
  }
  if (storyboard.leftOut.length > 0) {
    lines.push(
      '',
      `Planned but not in the deck, since nothing captured it: ${storyboard.leftOut.map((item) => `\`${item.id}\` (${item.reason})`).join(', ')}.`,
    );
  }
  return lines.join('\n') + '\n';
}

export async function publishMarkedComment(
  pullRequest,
  marker,
  body,
  issueComments,
) {
  const existingComment = (await issueComments.list(pullRequest)).find(
    (comment) => (comment.body ?? '').startsWith(marker),
  );
  if (existingComment) {
    await issueComments.update(existingComment.id, body);
    return { action: 'updated', commentId: existingComment.id };
  }
  const createdComment = await issueComments.create(pullRequest, body);
  return { action: 'posted', commentId: createdComment.id };
}

async function gatherAndRender(
  pullRequestNumber,
  { isFresh, isDraft, planFile },
) {
  const pullRequest = readPullRequest(pullRequestNumber);
  const comments = await gitHubIssueComments.list(pullRequestNumber);
  const paths = describePresentPaths(pullRequestNumber);
  const gate = isDraft
    ? skipReviewChecks()
    : requireReviewEndedAndGateGreen(comments, pullRequest);
  requireHeadPushedAndClean(pullRequest);
  requireNoBuiltStoryboard(paths, pullRequest, isFresh);
  const draftStoryboard = {
    ...(await buildStoryboardFromEvidence({
      pullRequest,
      comments,
      gate,
      planFile,
    })),
    ...(isDraft ? { isDraft: true } : {}),
  };
  writeJson(paths.storyboard, draftStoryboard);
  const storyboard = warnOfOrphanedEdits(
    applyNarration(draftStoryboard, readNarration(paths.narration)),
  );
  await warnOfUnreachableMedia(listDeckMedia(storyboard));
  writeDeckFiles(storyboard, paths);
  reportGathered(storyboard, paths);
}

function requireReviewEndedAndGateGreen(comments, pullRequest) {
  requireReviewEnded(comments);
  return requireGateGreenAtHead(pullRequest);
}

function skipReviewChecks() {
  console.log(
    'A draft: review and the gate are not checked, so present.sh publish refuses it. Gather again once review ends.',
  );
  return null;
}

async function listStaleEvidence(pullRequestNumber, { planFile }) {
  const pullRequest = readPullRequest(pullRequestNumber);
  const comments = await gitHubIssueComments.list(pullRequestNumber);
  requireHeadPushedAndClean(pullRequest);
  reportStale(
    await buildStoryboardFromEvidence({
      pullRequest,
      comments,
      gate: null,
      planFile,
    }),
  );
}

async function buildStoryboardFromEvidence({
  pullRequest,
  comments,
  gate,
  planFile,
}) {
  const plan = planFile
    ? await readCapturePlan({ planFile })
    : await readPlanIfAny(pullRequest.body);
  const evidence = combineEvidence(
    readManifestItems(pullRequest.number),
    readEvidenceFromComments(comments),
    pullRequest.headSha,
  );
  return buildStoryboard({
    pullRequest,
    plan,
    evidence,
    evidenceData: await fetchEvidenceData(evidence),
    changedFilesSinceCapture: readChangedFilesSinceCapture(
      evidence,
      pullRequest,
    ),
    comments,
    gate,
    planFile,
    builtAt: new Date().toISOString(),
  });
}

function readPullRequest(pullRequestNumber) {
  const fields = JSON.parse(
    runCommand('gh', [
      'pr',
      'view',
      String(pullRequestNumber),
      '--json',
      'number,title,body,headRefOid,headRefName,url',
    ]),
  );
  return {
    number: fields.number,
    title: fields.title,
    body: fields.body,
    headSha: fields.headRefOid,
    headBranch: fields.headRefName,
    url: fields.url,
  };
}

function requireReviewEnded(comments) {
  const reviewState = describeReviewState(comments);
  if (!reviewState.hasEnded) {
    throw new Error(
      `the review loop has not ended: ${reviewState.reason}. Present once review ends.`,
    );
  }
  console.log(`Review has ended: ${reviewState.reason}.`);
}

function requireGateGreenAtHead(pullRequest) {
  const checkRuns = JSON.parse(
    runCommand('gh', [
      'api',
      `repos/{owner}/{repo}/commits/${pullRequest.headSha}/check-runs?check_name=${GATE_CHECK_NAME}`,
      '--jq',
      '.check_runs',
    ]),
  );
  const gateRun = findGateRun(checkRuns);
  const gateProblem = describeGateProblem(gateRun, pullRequest.headSha);
  if (gateProblem) throw new Error(gateProblem);
  console.log(
    `The gate passed at head ${shortenCommit(pullRequest.headSha)}: ${gateRun.html_url}`,
  );
  return describeGate(gateRun);
}

function requireNoBuiltStoryboard(paths, pullRequest, isFresh) {
  const existingStoryboard = existsSync(paths.storyboard)
    ? readJson(paths.storyboard)
    : null;
  const storyboardProblem = describeStoryboardProblem(
    existingStoryboard,
    pullRequest.headSha,
    isFresh,
  );
  if (storyboardProblem) throw new Error(storyboardProblem);
}

function requireHeadPushedAndClean(pullRequest) {
  const headProblem = describeHeadProblem({
    pullRequestHead: pullRequest.headSha,
    headBranch: pullRequest.headBranch,
    localBranchCommit: readLocalBranchCommit(pullRequest.headBranch),
    currentBranch: runGit(['branch', '--show-current']).trim(),
    hasUncommittedChanges: runGit(['status', '--porcelain']).trim() !== '',
  });
  if (headProblem) throw new Error(headProblem);
  console.log(
    `Presenting head ${shortenCommit(pullRequest.headSha)}, as pushed.`,
  );
}

function readLocalBranchCommit(branch) {
  try {
    return runGit([
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ]).trim();
  } catch {
    return null;
  }
}

async function readPlanIfAny(pullRequestBody) {
  const issue = findClosedIssue(pullRequestBody);
  if (issue === null) {
    console.warn(
      'warning: the PR body closes no issue, so there is no showcase plan to tell the story from.',
    );
    return null;
  }
  try {
    return await fetchPlan(issue);
  } catch (error) {
    console.warn(`warning: no showcase plan for #${issue}: ${error.message}`);
    return null;
  }
}

function readManifestItems(pullRequestNumber) {
  const path = manifestPath(pullRequestNumber);
  if (!existsSync(path)) {
    console.log(
      'No manifest in this checkout, so the evidence is read from the PR’s comments.',
    );
    return [];
  }
  return readJson(path).items ?? [];
}

async function fetchEvidenceData(evidence) {
  const urls = evidence.flatMap((item) =>
    EVIDENCE_DATA_FILES.map((name) => item.files?.[name]).filter(Boolean),
  );
  const evidenceData = {};
  for (const url of new Set(urls)) {
    const response = await fetch(url);
    if (!response.ok) {
      console.warn(
        `warning: ${url} answered ${response.status}, so its scenes are left out`,
      );
      continue;
    }
    evidenceData[url] = await response.json();
  }
  return evidenceData;
}

async function warnOfUnreachableMedia(media) {
  for (const medium of media) {
    const response = await fetch(medium.url, { method: 'HEAD' });
    if (!response.ok) {
      console.warn(
        `warning: ${medium.url} answered ${response.status}, so its slide will show a broken ${medium.role}`,
      );
    }
  }
}

function writeDeckFiles(storyboard, paths) {
  const deckFiles = renderDeck(storyboard, {
    narrationClips: findVoicedClips(storyboard, paths.deckDir),
  });
  for (const [deckPath, content] of Object.entries(deckFiles)) {
    const file = join(paths.deckDir, deckPath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

function reportGathered(storyboard, paths) {
  console.log(
    `\nThe storyboard: ${storyboard.scenes.length} scenes, about ${countTotalMinutes(storyboard)} minutes.`,
  );
  console.log(`  ${paths.storyboard}`);
  console.log(`The deck page, to open in a browser:\n  ${paths.deckPage}`);
  reportStale(storyboard);
  for (const item of storyboard.leftOut) {
    console.log(
      `Left out, never faked: ${item.id} (${item.kind}): ${item.reason}.`,
    );
  }
  console.log(
    `\nWrite the narration in ${paths.narration}, by scene id, then tools/showcase/present.sh publish --local ${storyboard.pullRequest} to look at it, and tools/showcase/present.sh publish ${storyboard.pullRequest} to upload it.`,
  );
}

function reportStale(storyboard) {
  if (storyboard.stale.length === 0) {
    console.log(
      'Every evidence item is current: nothing it shows has changed since its capture.',
    );
    return;
  }
  console.log(
    '\nStale: something it shows changed since its capture. Recapture, then run present again:',
  );
  for (const item of storyboard.stale) {
    console.log(`  ${item.id} (${item.kind}): ${item.reason}`);
  }
  for (const command of storyboard.recaptureCommands) {
    console.log(`  $ ${command}`);
  }
}

function countTotalMinutes(storyboard) {
  const seconds = storyboard.scenes.reduce(
    (sum, scene) => sum + scene.seconds,
    0,
  );
  return Math.round(seconds / SECONDS_PER_MINUTE);
}

function renderFromStoryboard(pullRequestNumber) {
  const paths = describePresentPaths(pullRequestNumber);
  if (!existsSync(paths.storyboard)) {
    throw new Error(
      `there is no ${paths.storyboard}. Run tools/showcase/present.sh ${pullRequestNumber} first.`,
    );
  }
  writeDeckFiles(warnOfOrphanedEdits(readNarratedStoryboard(paths)), paths);
  console.log(`Rendered the deck page: ${paths.deckPage}`);
}

async function postPresentationComment(pullRequestNumber, deckUrl) {
  const paths = describePresentPaths(pullRequestNumber);
  const { storyboard } = readNarratedStoryboard(paths);
  const body = renderPresentationComment(storyboard, deckUrl);
  const outcome = await publishMarkedComment(
    pullRequestNumber,
    PRESENTATION_MARKER,
    body,
    gitHubIssueComments,
  );
  console.log(
    `The Presentation comment was ${outcome.action} on #${pullRequestNumber}, as comment ${outcome.commentId}.`,
  );
}

function runGit(gitArguments) {
  return runCommand('git', gitArguments);
}

function runCommand(program, commandArguments) {
  return execFileSync(program, commandArguments, {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

async function main() {
  const { command, pullRequest, rest, isFresh, isDraft, planFile } =
    parseArguments(process.argv.slice(2));
  await command.run(pullRequest, ...rest, { isFresh, isDraft, planFile });
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`present: ${error.message}`);
    process.exit(1);
  });
}
