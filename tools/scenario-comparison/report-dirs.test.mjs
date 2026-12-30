import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPORT_DIRS_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  'report-dirs.sh',
);
const ENVIRONMENT_NAME = 'scenarios-base';
const SCENARIO = 'cold-snap';
const SIDE_STARTED_AT = new Date('2026-01-01T12:00:00Z');
const BEFORE_IT_STARTED = new Date('2026-01-01T11:00:00Z');
const AFTER_IT_STARTED = new Date('2026-01-01T12:10:00Z');

let workDir;
let startedMarker;

function makeReportDir(name, writtenAt) {
  const reportDir = join(workDir, 'runs', ENVIRONMENT_NAME, 'scenarios', name);
  mkdirSync(reportDir, { recursive: true });
  utimesSync(reportDir, writtenAt, writtenAt);
  return reportDir;
}

function findNewReportDir() {
  const { status, stdout } = spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       source "$0"
       report_dir="$(find_new_report_dir "$@")"
       echo "found:$report_dir"`,
      REPORT_DIRS_SCRIPT,
      workDir,
      ENVIRONMENT_NAME,
      SCENARIO,
      startedMarker,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, TEMPESTAS_SANDBOX_RUNS: join(workDir, 'runs') },
    },
  );
  return { status, stdout: stdout.trim() };
}

describe('find_new_report_dir', () => {
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'report-dirs-'));
    startedMarker = join(workDir, 'side.started');
    writeFileSync(startedMarker, '');
    utimesSync(startedMarker, SIDE_STARTED_AT, SIDE_STARTED_AT);
  });
  afterEach(() => rmSync(workDir, { recursive: true, force: true }));

  it('finds nothing, and lets the comparison go on, when the side refused its first scenario', () => {
    assert.deepEqual(findNewReportDir(), { status: 0, stdout: 'found:' });
  });

  it('finds the report written since the side started', () => {
    const reportDir = makeReportDir(`${SCENARIO}-new`, AFTER_IT_STARTED);
    assert.deepEqual(findNewReportDir(), {
      status: 0,
      stdout: `found:${reportDir}`,
    });
  });

  it("never takes an earlier run's report for this one", () => {
    makeReportDir(`${SCENARIO}-old`, BEFORE_IT_STARTED);
    assert.deepEqual(findNewReportDir(), { status: 0, stdout: 'found:' });
  });
});
