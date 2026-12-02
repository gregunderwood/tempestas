import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_CHECKOUT_LIBRARY = fileURLToPath(
  new URL('./base-checkout.sh', import.meta.url),
);
const STALE_MERGE_BASE = 'stale0000000000';

let stubDir;

function writeStub(name, script) {
  const stubPath = join(stubDir, name);
  writeFileSync(stubPath, `#!/usr/bin/env bash\n${script}\n`);
  chmodSync(stubPath, 0o755);
}

function findMergeBaseWith({ isGhWorking, isFetchWorking }) {
  writeStub('gh', isGhWorking ? 'echo main' : 'exit 1');
  writeStub(
    'git',
    [
      `if [[ " $* " == *" fetch "* ]]; then exit ${isFetchWorking ? 0 : 1}; fi`,
      `echo ${STALE_MERGE_BASE}`,
    ].join('\n'),
  );
  return spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail; REPO_ROOT=/nowhere; source "$1"; merge_base="$(find_pull_request_merge_base 268)"; echo "$merge_base"`,
      'find-merge-base',
      BASE_CHECKOUT_LIBRARY,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` },
    },
  );
}

describe('finding a PR merge-base', () => {
  before(() => {
    stubDir = mkdtempSync(join(tmpdir(), 'base-checkout-stubs-'));
  });

  after(() => {
    rmSync(stubDir, { recursive: true, force: true });
  });

  it('gives the merge-base when gh and the fetch work', () => {
    const outcome = findMergeBaseWith({
      isGhWorking: true,
      isFetchWorking: true,
    });
    assert.equal(outcome.status, 0);
    assert.equal(outcome.stdout.trim(), STALE_MERGE_BASE);
  });

  it('stops when gh cannot name the base branch', () => {
    const outcome = findMergeBaseWith({
      isGhWorking: false,
      isFetchWorking: true,
    });
    assert.notEqual(outcome.status, 0);
    assert.equal(outcome.stdout, '');
  });

  it('stops when the fetch fails, rather than using a stale base', () => {
    const outcome = findMergeBaseWith({
      isGhWorking: true,
      isFetchWorking: false,
    });
    assert.notEqual(outcome.status, 0);
    assert.equal(outcome.stdout, '');
  });
});
