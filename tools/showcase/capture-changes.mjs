import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCapturedAt } from './storyboard.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FULL_COMMIT_LENGTH = 40;

// Maps each capture commit, as its evidence records it, to the files changed between it and head, or to null when it cannot be found.
export function readChangedFilesSinceCapture(
  evidence,
  pullRequest,
  repositoryRoot = REPOSITORY_ROOT,
) {
  const findCommit = createCommitFinder(repositoryRoot, pullRequest.number);
  const head = findCommit(pullRequest.headSha);
  if (!head) {
    console.warn(
      `warning: head ${pullRequest.headSha} cannot be found here or on origin, so every item not captured at head counts as stale`,
    );
    return {};
  }
  const changedFilesByCommit = {};
  for (const commit of listCaptureCommits(evidence, pullRequest.headSha)) {
    const capture = findCommit(commit);
    changedFilesByCommit[commit] = capture
      ? listChangedFiles(repositoryRoot, capture, head)
      : null;
  }
  return changedFilesByCommit;
}

function listCaptureCommits(evidence, headSha) {
  const commits = evidence
    .filter((item) => item.commit && !isCapturedAt(item, headSha))
    .map((item) => item.commit);
  return [...new Set(commits)];
}

function createCommitFinder(repositoryRoot, pullRequestNumber) {
  let hasFetchedPullRequest = false;
  return (commit) => {
    const localCommit = resolveCommit(repositoryRoot, commit);
    if (localCommit) return localCommit;
    if (!hasFetchedPullRequest) {
      fetchPullRequestCommits(repositoryRoot, pullRequestNumber);
      hasFetchedPullRequest = true;
    }
    if (commit.length === FULL_COMMIT_LENGTH) {
      tryGit(repositoryRoot, ['fetch', '--quiet', 'origin', commit]);
    }
    return resolveCommit(repositoryRoot, commit);
  };
}

// A short commit cannot be fetched by name, so the PR's head ref brings every commit pushed to it.
function fetchPullRequestCommits(repositoryRoot, pullRequestNumber) {
  tryGit(repositoryRoot, [
    'fetch',
    '--quiet',
    'origin',
    `refs/pull/${pullRequestNumber}/head`,
  ]);
}

function resolveCommit(repositoryRoot, commit) {
  const resolved = tryGit(repositoryRoot, [
    'rev-parse',
    '--verify',
    '--quiet',
    `${commit}^{commit}`,
  ]);
  return resolved?.trim() || null;
}

function listChangedFiles(repositoryRoot, capture, head) {
  return runGit(repositoryRoot, [
    'diff',
    '--name-only',
    '--no-renames',
    capture,
    head,
  ])
    .split('\n')
    .filter(Boolean);
}

function tryGit(repositoryRoot, gitArguments) {
  try {
    return runGit(repositoryRoot, gitArguments);
  } catch {
    return null;
  }
}

function runGit(repositoryRoot, gitArguments) {
  return execFileSync('git', gitArguments, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}
