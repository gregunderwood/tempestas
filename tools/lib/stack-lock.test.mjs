import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_LIB_DIR = fileURLToPath(new URL('.', import.meta.url));
const E2E_STACK = fileURLToPath(new URL('../e2e-stack.sh', import.meta.url));
const STACK = 'screenshots';
const HOLD_SECONDS_FOR_QUEUED_RUNS = 1;
const HOLD_SECONDS_UNTIL_KILLED = 30;
const SHORT_WAIT_LIMIT_SECONDS = 2;
const LONGEST_HANDOVER_AFTER_A_KILL_MS = 2000;
const POLL_INTERVAL_MS = 20;
const LEFTOVER_DATABASE = 'tempestas_pr_258_after';
const SLOW_TEAR_DOWN_SECONDS = 2;
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >>"$FAKE_DOCKER_LOG"
`;

// Stands in for a capture tool: it takes the stack the way the real ones do, then holds it a while.
const DUMMY_CAPTURE = `
  set -euo pipefail
  source "$TOOLS_LIB_DIR/console.sh"
  source "$TOOLS_LIB_DIR/failure.sh"
  source "$TOOLS_LIB_DIR/stack-lock.sh"
  TOOL_NAME=dummy-capture
  take_stack_lock "$STACK"
  if [[ -n "\${SLOW_TEAR_DOWN_SECONDS:-}" ]]; then
    trap 'sleep "$SLOW_TEAR_DOWN_SECONDS"; forget_stack_leftovers; echo "torn down"; exit 143' TERM
  fi
  if [[ -n "\${EARLIER_SERVER_GROUP:-}" ]] && kill -0 -- "-$EARLIER_SERVER_GROUP" 2>/dev/null; then
    echo "the earlier run's server is still running"
  fi
  if [[ -n "\${START_SERVER_AND_DATABASE:-}" ]]; then
    setsid sleep "$HOLD_SECONDS" </dev/null >/dev/null 2>&1 &
    remember_stack_process_group "$!"
    echo "server group $!"
    remember_stack_database tempestas-db tempestas "$LEFTOVER_DATABASE"
  fi
  echo "started"
  sleep "$HOLD_SECONDS"
  echo "finished"
`;

let runtimeDir;
let runningProcesses;
let leftoverProcessGroups;

function installFakeDocker() {
  const binDir = join(runtimeDir, 'bin');
  mkdirSync(binDir);
  writeFileSync(join(binDir, 'docker'), FAKE_DOCKER);
  chmodSync(join(binDir, 'docker'), 0o755);
  return binDir;
}

function fakeDockerLog() {
  try {
    return readFileSync(join(runtimeDir, 'docker.log'), 'utf8');
  } catch {
    return '';
  }
}

function startDummyCapture({
  pullRequest,
  worktree,
  holdSeconds,
  waitLimitSeconds,
  extraEnvironment = {},
}) {
  const child = spawn('bash', ['-c', DUMMY_CAPTURE], {
    detached: true,
    env: {
      PATH: `${join(runtimeDir, 'bin')}:${process.env.PATH}`,
      XDG_RUNTIME_DIR: runtimeDir,
      TOOLS_LIB_DIR,
      STACK,
      REPO_ROOT: `/worktrees/${worktree}`,
      PULL_REQUEST: String(pullRequest),
      HOLD_SECONDS: String(holdSeconds),
      FAKE_DOCKER_LOG: join(runtimeDir, 'docker.log'),
      LEFTOVER_DATABASE,
      ...(waitLimitSeconds
        ? { SHOWCASE_LOCK_WAIT: String(waitLimitSeconds) }
        : {}),
      ...extraEnvironment,
    },
  });
  return watchRun(child, `PR #${pullRequest}`);
}

function watchRun(child, label) {
  runningProcesses.push(child);
  const run = {
    label,
    child,
    output: [],
    startedAt: null,
    finishedAt: null,
    tornDownAt: null,
  };
  const record = (stream) => (chunk) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      run.output.push(`${stream}: ${line}`);
      if (line === 'started') run.startedAt = Date.now();
      if (line === 'finished') run.finishedAt = Date.now();
      if (line === 'torn down') run.tornDownAt = Date.now();
    }
  };
  child.stdout.on('data', record('stdout'));
  child.stderr.on('data', record('stderr'));
  run.exited = once(child, 'close').then(([exitCode]) => exitCode);
  return run;
}

async function waitUntil(condition) {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

function hasStarted(run) {
  return run.startedAt !== null;
}

function waitingLines(run) {
  return run.output.filter((line) => line.includes('waiting for the'));
}

function showOutput(context, runs) {
  for (const run of runs) {
    for (const line of run.output) context.diagnostic(`${run.label} ${line}`);
  }
}

function stopProcessGroup(processGroup) {
  try {
    process.kill(-processGroup, 'SIGKILL');
  } catch {
    // The run and everything it started have already exited.
  }
}

function isProcessGroupRunning(processGroup) {
  try {
    process.kill(-processGroup, 0);
    return true;
  } catch {
    return false;
  }
}

function serverGroupOf(run) {
  const line = run.output.find((outputLine) =>
    outputLine.startsWith('stdout: server group '),
  );
  return line && Number(line.split(' ').at(-1));
}

async function assertKilledRunLeavesAClearStack(context, killHolder) {
  const killedRun = startDummyCapture({
    pullRequest: 258,
    worktree: '258-walkthrough-recorder',
    holdSeconds: HOLD_SECONDS_UNTIL_KILLED,
    extraEnvironment: { START_SERVER_AND_DATABASE: 'yes' },
  });
  await waitUntil(() => hasStarted(killedRun));
  const serverGroup = serverGroupOf(killedRun);
  leftoverProcessGroups.push(serverGroup);
  const nextRun = startDummyCapture({
    pullRequest: 259,
    worktree: '259-next-in-line',
    holdSeconds: 0,
    extraEnvironment: { EARLIER_SERVER_GROUP: String(serverGroup) },
  });
  await waitUntil(() => waitingLines(nextRun).length > 0);

  const killedAt = Date.now();
  killHolder(killedRun);
  const nextExitCode = await nextRun.exited;
  const handoverMs = nextRun.startedAt - killedAt;
  context.diagnostic(
    `the next run started ${handoverMs} ms after the holder was killed`,
  );
  context.diagnostic(`docker was asked to: ${fakeDockerLog().trim()}`);
  showOutput(context, [killedRun, nextRun]);

  assert.equal(nextExitCode, 0);
  assert.ok(
    !isProcessGroupRunning(serverGroup),
    "the killed run's server is still running",
  );
  assert.ok(
    !nextRun.output.some((line) =>
      line.includes("the earlier run's server is still running"),
    ),
    "the next run started while the killed run's server was still running",
  );
  assert.match(
    fakeDockerLog(),
    new RegExp(
      `exec tempestas-db dropdb -U tempestas --if-exists --force ${LEFTOVER_DATABASE}`,
    ),
  );
  assert.ok(
    handoverMs < LONGEST_HANDOVER_AFTER_A_KILL_MS,
    `the handover took ${handoverMs} ms`,
  );
}

describe('the stack lock', () => {
  beforeEach(() => {
    runtimeDir = mkdtempSync(join(tmpdir(), 'stack-lock-'));
    runningProcesses = [];
    leftoverProcessGroups = [];
    installFakeDocker();
  });

  afterEach(() => {
    runningProcesses.forEach((child) => stopProcessGroup(child.pid));
    leftoverProcessGroups.forEach(stopProcessGroup);
    rmSync(runtimeDir, { recursive: true, force: true });
  });

  it('runs-queue-for-a-stack: three runs started together all finish, one after another, and the waiting ones say once who holds the stack', async (context) => {
    const runs = [258, 259, 260].map((pullRequest) =>
      startDummyCapture({
        pullRequest,
        worktree: `${pullRequest}-some-issue`,
        holdSeconds: HOLD_SECONDS_FOR_QUEUED_RUNS,
      }),
    );
    const exitCodes = await Promise.all(runs.map((run) => run.exited));
    showOutput(context, runs);

    assert.deepEqual(exitCodes, [0, 0, 0]);
    const inStartOrder = [...runs].sort(
      (first, second) => first.startedAt - second.startedAt,
    );
    for (let index = 1; index < inStartOrder.length; index++) {
      assert.ok(
        inStartOrder[index].startedAt >= inStartOrder[index - 1].finishedAt,
        `${inStartOrder[index].label} started before ${inStartOrder[index - 1].label} finished`,
      );
    }
    assert.equal(waitingLines(inStartOrder[0]).length, 0);
    for (const waitingRun of inStartOrder.slice(1)) {
      assert.equal(waitingLines(waitingRun).length, 1);
      assert.match(
        waitingLines(waitingRun)[0],
        /waiting for the screenshots stack: PR #\d+ in \d+-some-issue$/,
      );
    }
  });

  it('killed-run-frees-the-stack: a run killed while its server runs has that server stopped and its database dropped before the next one starts', (context) =>
    assertKilledRunLeavesAClearStack(context, (run) =>
      run.child.kill('SIGKILL'),
    ));

  it('killed-run-frees-the-stack: a run killed with its whole process group, watcher and all, has its server stopped and its database dropped by the next run before it starts', (context) =>
    assertKilledRunLeavesAClearStack(context, (run) =>
      stopProcessGroup(run.child.pid),
    ));

  it('killed-run-frees-the-stack: a run whose whole process group is sent SIGTERM keeps the stack until its own tear-down has finished', async (context) => {
    const terminatedRun = startDummyCapture({
      pullRequest: 258,
      worktree: '258-walkthrough-recorder',
      holdSeconds: HOLD_SECONDS_UNTIL_KILLED,
      extraEnvironment: {
        SLOW_TEAR_DOWN_SECONDS: String(SLOW_TEAR_DOWN_SECONDS),
      },
    });
    await waitUntil(() => hasStarted(terminatedRun));
    const nextRun = startDummyCapture({
      pullRequest: 259,
      worktree: '259-next-in-line',
      holdSeconds: 0,
    });
    await waitUntil(() => waitingLines(nextRun).length > 0);

    process.kill(-terminatedRun.child.pid, 'SIGTERM');
    const nextExitCode = await nextRun.exited;
    showOutput(context, [terminatedRun, nextRun]);

    assert.equal(nextExitCode, 0);
    assert.notEqual(terminatedRun.tornDownAt, null);
    assert.ok(
      nextRun.startedAt >= terminatedRun.tornDownAt,
      'the next run started before the terminated run had torn down',
    );
  });

  it('wait-limit-names-the-holder: a run that waits past SHOWCASE_LOCK_WAIT refuses, naming the PR and worktree holding the stack', async (context) => {
    const holdingRun = startDummyCapture({
      pullRequest: 258,
      worktree: '258-walkthrough-recorder',
      holdSeconds: HOLD_SECONDS_UNTIL_KILLED,
    });
    await waitUntil(() => hasStarted(holdingRun));
    const impatientRun = startDummyCapture({
      pullRequest: 259,
      worktree: '259-next-in-line',
      holdSeconds: 0,
      waitLimitSeconds: SHORT_WAIT_LIMIT_SECONDS,
    });
    const exitCode = await impatientRun.exited;
    showOutput(context, [holdingRun, impatientRun]);

    assert.equal(exitCode, 1);
    assert.equal(impatientRun.startedAt, null);
    assert.ok(
      impatientRun.output.some((line) =>
        line.includes(
          `the screenshots stack is still held after ${SHORT_WAIT_LIMIT_SECONDS} s (SHOWCASE_LOCK_WAIT), by PR #258 in 258-walkthrough-recorder`,
        ),
      ),
    );
  });

  it('port-check-after-the-lock: with the lock free, tools/e2e-stack.sh still refuses a port something else holds, naming the port', async (context) => {
    const strayServer = createServer();
    strayServer.listen(0, '127.0.0.1');
    await once(strayServer, 'listening');
    const heldPort = strayServer.address().port;
    try {
      const child = spawn(E2E_STACK, [], {
        detached: true,
        env: {
          PATH: process.env.PATH,
          XDG_RUNTIME_DIR: runtimeDir,
          E2E_STACK_SERVER_PORT: String(heldPort),
        },
      });
      const run = watchRun(child, 'tools/e2e-stack.sh');
      const exitCode = await run.exited;
      showOutput(context, [run]);

      assert.equal(exitCode, 1);
      assert.equal(waitingLines(run).length, 0);
      assert.ok(
        run.output.some((line) =>
          line.includes(`something is already listening on port ${heldPort}`),
        ),
      );
    } finally {
      strayServer.close();
    }
  });
});
