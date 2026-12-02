import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findClosedIssue } from './capture-plan.mjs';
import {
  SLIDE_VIDEO_BYTES_AT_MOST,
  listDeckMedia,
  renderDeck,
} from './deck.mjs';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import { fetchPlan, gitHubIssueComments } from './plan-comment.mjs';
import { describeReviewState } from './review-rounds.mjs';
import { manifestPath } from './showcase-manifest.mjs';
import { buildStoryboard } from './storyboard.mjs';

export const PRESENTATION_MARKER = '<!-- showcase-presentation -->';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SHORT_COMMIT_LENGTH = 7;
const SECONDS_PER_MINUTE = 60;
const EVIDENCE_DATA_FILES = ['data', 'chapters'];

const USAGE = `Usage, from tools/showcase/present.sh:
  present.mjs gather <pr>               check review has ended and head is pushed, then write the storyboard, the deck and the media to upload
  present.mjs render <pr>               render the deck again from storyboard.json and assets.json
  present.mjs comment <pr> <deck url>   post or update the Presentation comment`;

const COMMANDS = {
  gather: { argumentCount: 1, run: gatherAndRender },
  render: { argumentCount: 1, run: renderFromStoryboard },
  comment: { argumentCount: 2, run: postPresentationComment },
};

export function parseArguments(commandLine) {
  const [commandName, pullRequestArgument, ...rest] = commandLine;
  const command = COMMANDS[commandName];
  const pullRequest = Number(pullRequestArgument);
  if (
    !command ||
    !Number.isInteger(pullRequest) ||
    pullRequest < 1 ||
    rest.length !== command.argumentCount - 1
  ) {
    throw new Error(USAGE);
  }
  return { command, pullRequest, rest };
}

export function describePresentPaths(pullRequest) {
  const showcaseDir = dirname(manifestPath(pullRequest));
  const deckDir = join(showcaseDir, 'deck');
  return {
    storyboard: join(showcaseDir, 'storyboard.json'),
    deckDir,
    mediaDir: join(deckDir, 'media'),
    mediaList: join(deckDir, 'media.json'),
    assets: join(deckDir, 'assets.json'),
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
    return `the local branch ${headBranch} is at ${shortCommit(localBranchCommit)}, but the PR is at ${shortCommit(pullRequestHead)}. Push it, or pull, first.`;
  }
  if (currentBranch === headBranch && hasUncommittedChanges) {
    return `${headBranch} is checked out here with uncommitted changes, so the deck would not show what is pushed. Commit and push them first.`;
  }
  return null;
}

export function mediaFileName(url) {
  const pathParts = new URL(url).pathname.split('/').filter((part) => part);
  return pathParts.slice(-2).join('-');
}

export function toAssetUrlsByMediaUrl(media, assetUrlsByFile) {
  return Object.fromEntries(
    media
      .filter((medium) => assetUrlsByFile[medium.file])
      .map((medium) => [medium.url, assetUrlsByFile[medium.file]]),
  );
}

export function renderPresentationComment(storyboard, deckUrl) {
  const source = storyboard.issue
    ? `the showcase plan on #${storyboard.issue} and the evidence on this PR`
    : 'the evidence on this PR';
  const lines = [
    PRESENTATION_MARKER,
    '## Presentation',
    '',
    `**[Open the deck](${deckUrl})**: ${storyboard.scenes.length + 1} slides with speaker notes that tell this PR's story for ${storyboard.audience}. Built at \`${shortCommit(storyboard.head)}\` from ${source}, by the \`present\` skill. It exports to PowerPoint and PDF.`,
    '',
    'The deck is private until it is shared from its Share menu, so until then the link opens only for its owner.',
  ];
  if (storyboard.stale.length > 0) {
    lines.push(
      '',
      `Captured before head and not recaptured: ${storyboard.stale.map((item) => `\`${item.id}\` at \`${shortCommit(item.commit ?? 'unknown')}\``).join(', ')}.`,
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

async function gatherAndRender(pullRequestNumber) {
  const pullRequest = readPullRequest(pullRequestNumber);
  const comments = await gitHubIssueComments.list(pullRequestNumber);
  requireReviewEnded(comments);
  requireHeadPushedAndClean(pullRequest);
  const plan = await readPlanIfAny(pullRequest.body);
  const evidence = combineEvidence(
    readManifestItems(pullRequestNumber),
    readEvidenceFromComments(comments),
  );
  const storyboard = buildStoryboard({
    pullRequest,
    plan,
    evidence,
    evidenceData: await fetchEvidenceData(evidence),
    comments,
    builtAt: new Date().toISOString(),
  });
  const paths = describePresentPaths(pullRequestNumber);
  writeJson(paths.storyboard, storyboard);
  const media = await downloadMedia(listDeckMedia(storyboard), paths);
  writeJson(paths.mediaList, media);
  writeDeckFiles(storyboard, media, paths);
  reportGathered(storyboard, media, paths);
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
    `Presenting head ${shortCommit(pullRequest.headSha)}, as pushed.`,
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

async function downloadMedia(media, paths) {
  rmSync(paths.mediaDir, { recursive: true, force: true });
  mkdirSync(paths.mediaDir, { recursive: true });
  const downloaded = [];
  for (const medium of media) {
    const file = mediaFileName(medium.url);
    const response = await fetch(medium.url);
    if (!response.ok) {
      console.warn(
        `warning: ${medium.url} answered ${response.status}, so it shows as an empty frame`,
      );
      continue;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(join(paths.mediaDir, file), bytes);
    downloaded.push({
      ...medium,
      file,
      bytes: bytes.length,
      isUploadable:
        medium.role !== 'video' || bytes.length <= SLIDE_VIDEO_BYTES_AT_MOST,
    });
  }
  return downloaded;
}

function writeDeckFiles(storyboard, media, paths) {
  const assetUrlsByFile = existsSync(paths.assets)
    ? readJson(paths.assets)
    : {};
  const deckFiles = renderDeck(
    storyboard,
    toAssetUrlsByMediaUrl(media, assetUrlsByFile),
  );
  rmSync(join(paths.deckDir, 'project'), { recursive: true, force: true });
  for (const [deckPath, content] of Object.entries(deckFiles)) {
    const file = join(paths.deckDir, deckPath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return Object.keys(deckFiles);
}

function reportGathered(storyboard, media, paths) {
  console.log(
    `\nThe storyboard: ${storyboard.scenes.length} scenes, about ${totalMinutes(storyboard)} minutes.`,
  );
  console.log(`  ${paths.storyboard}`);
  console.log(
    `The deck files, for the Slides type:\n  ${join(paths.deckDir, 'project')}`,
  );
  reportStale(storyboard);
  for (const item of storyboard.leftOut) {
    console.log(
      `Left out, never faked: ${item.id} (${item.kind}): ${item.reason}.`,
    );
  }
  console.log(
    `\nMedia to upload as deck assets, then list in ${paths.assets} as {"<file>": "<asset url>"}:`,
  );
  for (const medium of media) {
    const note = medium.isUploadable
      ? ''
      : '  (too big for a slide: the slide shows its picture and links to the player)';
    console.log(`  ${join(paths.mediaDir, medium.file)}${note}`);
  }
}

function reportStale(storyboard) {
  if (storyboard.stale.length === 0) {
    console.log('Every evidence item was captured at head.');
    return;
  }
  console.log(
    '\nStale: captured before head. Recapture, then run present again:',
  );
  for (const item of storyboard.stale) {
    console.log(
      `  ${item.id} (${item.kind}) at ${shortCommit(item.commit ?? 'unknown')}`,
    );
  }
  for (const command of storyboard.recaptureCommands) {
    console.log(`  $ ${command}`);
  }
}

function totalMinutes(storyboard) {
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
  const media = existsSync(paths.mediaList) ? readJson(paths.mediaList) : [];
  const written = writeDeckFiles(readJson(paths.storyboard), media, paths);
  console.log(
    `Rendered ${written.length} deck files into ${join(paths.deckDir, 'project')}`,
  );
}

async function postPresentationComment(pullRequestNumber, deckUrl) {
  const paths = describePresentPaths(pullRequestNumber);
  const body = renderPresentationComment(readJson(paths.storyboard), deckUrl);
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

function shortCommit(commit) {
  return commit.slice(0, SHORT_COMMIT_LENGTH);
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
  const { command, pullRequest, rest } = parseArguments(process.argv.slice(2));
  await command.run(pullRequest, ...rest);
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
