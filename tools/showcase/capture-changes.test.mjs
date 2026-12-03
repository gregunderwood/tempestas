import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readChangedFilesSinceCapture } from './capture-changes.mjs';

const MISSING_COMMIT = 'f00dfee';

function runGit(repositoryRoot, gitArguments) {
  return execFileSync('git', gitArguments, {
    cwd: repositoryRoot,
    encoding: 'utf8',
  }).trim();
}

function commitFile(repositoryRoot, path, content) {
  const file = join(repositoryRoot, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  runGit(repositoryRoot, ['add', path]);
  runGit(repositoryRoot, ['commit', '--quiet', '-m', `change ${path}`]);
  return runGit(repositoryRoot, ['rev-parse', 'HEAD']);
}

describe('reading the files changed since each capture', () => {
  let repositoryRoot;
  let captureCommit;
  let headCommit;

  before(() => {
    repositoryRoot = mkdtempSync(join(tmpdir(), 'capture-changes-'));
    runGit(repositoryRoot, ['init', '--quiet']);
    runGit(repositoryRoot, ['config', 'user.email', 'test@example.com']);
    runGit(repositoryRoot, ['config', 'user.name', 'Test']);
    captureCommit = commitFile(repositoryRoot, 'apps/web/src/main.ts', 'one');
    commitFile(repositoryRoot, 'docs/Showcase.md', 'two');
    headCommit = commitFile(repositoryRoot, 'apps/web/src/main.ts', 'three');
  });

  after(() => rmSync(repositoryRoot, { recursive: true, force: true }));

  it('lists the files changed between a short capture commit and head', () => {
    const shortCapture = captureCommit.slice(0, 7);
    const changedFiles = readChangedFilesSinceCapture(
      [
        { id: 'pr-screenshots', commit: shortCapture },
        { id: 'at-head', commit: headCommit },
      ],
      { number: 270, headSha: headCommit },
      repositoryRoot,
    );
    assert.deepEqual(changedFiles, {
      [shortCapture]: ['apps/web/src/main.ts', 'docs/Showcase.md'],
    });
  });

  it('maps a capture commit that cannot be found to null', () => {
    const changedFiles = readChangedFilesSinceCapture(
      [{ id: 'configuration-api', commit: MISSING_COMMIT }],
      { number: 270, headSha: headCommit },
      repositoryRoot,
    );
    assert.deepEqual(changedFiles, { [MISSING_COMMIT]: null });
  });

  it('lists both paths of a file moved since the capture', () => {
    const movedFrom = 'apps/web/src/main.ts';
    const movedTo = 'scratch/main.ts';
    mkdirSync(join(repositoryRoot, 'scratch'));
    runGit(repositoryRoot, ['mv', movedFrom, movedTo]);
    runGit(repositoryRoot, ['commit', '--quiet', '-m', 'move main']);
    const movedHead = runGit(repositoryRoot, ['rev-parse', 'HEAD']);
    const changedFiles = readChangedFilesSinceCapture(
      [{ id: 'pr-screenshots', commit: headCommit }],
      { number: 270, headSha: movedHead },
      repositoryRoot,
    );
    assert.deepEqual(changedFiles, { [headCommit]: [movedFrom, movedTo] });
  });
});
