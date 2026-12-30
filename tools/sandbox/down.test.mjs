import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOWN_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'down.sh');
const STOP_DEADLINE_SECONDS = 2;

// Says when it is ready, then handles SIGTERM as told: ignores it, or logs its name after a delay and exits.
const STAND_IN = `
  const [, , name, onTerminate, exitLog] = process.argv;
  process.on('SIGTERM', () => {
    if (onTerminate === 'ignore') return;
    setTimeout(() => {
      require('node:fs').appendFileSync(exitLog, name + '\\n');
      process.exit(0);
    }, Number(onTerminate));
  });
  setInterval(() => {}, 1000);
  console.log('ready');
`;
const IGNORES_TERMINATE = 'ignore';
const EXITS_AT_ONCE = '0';
const EXITS_AFTER_A_WHILE = '500';

let workDir;
let runsDir;
let startedProcesses;

function runDirOf(environmentName) {
  return join(runsDir, environmentName);
}

function exitLogOf(environmentName) {
  return join(runDirOf(environmentName), 'exits.log');
}

function recordEnvironment(environmentName, slot) {
  mkdirSync(join(runDirOf(environmentName), 'credentials'), {
    recursive: true,
  });
  writeFileSync(
    join(runDirOf(environmentName), 'environment.state'),
    `SLOT=${slot}\n`,
  );
  writeFileSync(join(runDirOf(environmentName), 'pids'), '');
  writeFileSync(join(runDirOf(environmentName), 'server.js'), STAND_IN);
}

function recordPid(environmentName, processName, pid) {
  appendFileSync(
    join(runDirOf(environmentName), 'pids'),
    `${processName} ${pid}\n`,
  );
}

async function startProcess(commandArguments) {
  const started = spawn(process.execPath, commandArguments, {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  startedProcesses.push(started);
  await once(started.stdout, 'data');
  return started;
}

async function startStandIn(
  environmentName,
  processName,
  { onTerminate = EXITS_AT_ONCE, isRecorded = true, extraArguments = [] } = {},
) {
  const started = await startProcess([
    join(runDirOf(environmentName), 'server.js'),
    processName,
    onTerminate,
    exitLogOf(environmentName),
    ...extraArguments,
  ]);
  if (isRecorded) recordPid(environmentName, processName, started.pid);
  return started;
}

function environmentForScripts() {
  return {
    ...process.env,
    PATH: `${join(workDir, 'bin')}${delimiter}${process.env.PATH}`,
    TEMPESTAS_SANDBOX_RUNS: runsDir,
    TEMPESTAS_SANDBOX_STOP_DEADLINE_SECONDS: String(STOP_DEADLINE_SECONDS),
  };
}

function takeDown(environmentName) {
  const result = spawnSync(DOWN_SCRIPT, ['--name', environmentName], {
    encoding: 'utf8',
    env: environmentForScripts(),
  });
  console.log(result.stdout.trim().replaceAll(/^/gm, '    '));
  return { status: result.status, output: result.stdout };
}

// Asked of the system, as this process has had no turn yet to hear that its child ended.
function isRunning(started) {
  const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', started.pid], {
    encoding: 'utf8',
  });
  return stdout.trim() !== '' && !stdout.startsWith('Z');
}

function isRecorded(environmentName) {
  return existsSync(join(runDirOf(environmentName), 'environment.state'));
}

describe('taking a sandbox environment down', () => {
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'sandbox-down-'));
    runsDir = join(workDir, 'run');
    startedProcesses = [];
    // No test starts a container, so none may ask the machine's own Docker about one.
    mkdirSync(join(workDir, 'bin'));
    writeFileSync(join(workDir, 'bin', 'docker'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(workDir, 'bin', 'docker'), 0o755);
    recordEnvironment('staging', 1);
    recordEnvironment('layout-trial', 2);
  });

  afterEach(() => {
    for (const started of startedProcesses) started.kill('SIGKILL');
    rmSync(workDir, { recursive: true, force: true });
  });

  it('forces a process that ignores SIGTERM at the deadline, names it, and frees the slot', async () => {
    const hungServer = await startStandIn('staging', 'server-elantris', {
      onTerminate: IGNORES_TERMINATE,
    });

    const { status, output } = takeDown('staging');

    assert.equal(status, 0);
    assert.match(
      output,
      new RegExp(
        `forced server-elantris \\(${hungServer.pid}\\): still running ${STOP_DEADLINE_SECONDS} s`,
      ),
    );
    assert.equal(isRunning(hungServer), false);
    assert.equal(isRecorded('staging'), false);
  });

  it("leaves a second environment's processes running, even one that would have to be forced", async () => {
    await startStandIn('staging', 'server-elantris', {
      onTerminate: IGNORES_TERMINATE,
    });
    const neighbour = await startStandIn('layout-trial', 'server-elantris', {
      onTerminate: IGNORES_TERMINATE,
    });
    const politeNeighbour = await startStandIn('layout-trial', 'sim');

    takeDown('staging');

    assert.equal(isRunning(neighbour), true);
    assert.equal(isRunning(politeNeighbour), true);
    assert.equal(isRecorded('layout-trial'), true);
  });

  it('waits for a slow process instead of forcing it', async () => {
    await startStandIn('staging', 'server-elantris', {
      onTerminate: EXITS_AFTER_A_WHILE,
    });

    const { output } = takeDown('staging');

    assert.match(output, /stopped server-elantris/);
    assert.doesNotMatch(output, /forced/);
    assert.equal(
      readFileSync(exitLogOf('staging'), 'utf8'),
      'server-elantris\n',
    );
  });

  it('stops the broker only once everything that talks to it has gone', async () => {
    await startStandIn('staging', 'mosquitto', {
      extraArguments: [join(runDirOf('staging'), 'mosquitto.conf')],
    });
    await startStandIn('staging', 'server-elantris', {
      onTerminate: EXITS_AFTER_A_WHILE,
    });

    takeDown('staging');

    assert.equal(
      readFileSync(exitLogOf('staging'), 'utf8'),
      'server-elantris\nmosquitto\n',
    );
  });

  it("never signals a recorded pid that is now somebody else's process", async () => {
    const stranger = await startProcess([
      '-e',
      'console.log("ready"); setInterval(() => {}, 1000)',
    ]);
    recordPid('staging', 'server-elantris', stranger.pid);

    takeDown('staging');

    assert.equal(isRunning(stranger), true);
    assert.equal(isRecorded('staging'), false);
  });

  it('finds a leftover server after its environment was already forgotten', async () => {
    const leftover = await startStandIn('staging', 'server-elantris', {
      onTerminate: IGNORES_TERMINATE,
      isRecorded: false,
    });
    rmSync(join(runDirOf('staging'), 'environment.state'));

    const { output } = takeDown('staging');

    assert.match(output, new RegExp(`forced node \\(${leftover.pid}\\)`));
    assert.equal(isRunning(leftover), false);
  });

  it('spares the shell that runs it, whatever that shell names', () => {
    const { status, stdout } = spawnSync(
      'bash',
      [
        '-c',
        `: ${runDirOf('staging')}/; "$0" --name staging; echo survived`,
        DOWN_SCRIPT,
      ],
      { encoding: 'utf8', env: environmentForScripts() },
    );

    assert.equal(status, 0);
    assert.match(stdout, /staging is down\nsurvived/);
  });

  it('says so when there is nothing to take down', () => {
    rmSync(runDirOf('staging'), { recursive: true });

    const { status, output } = takeDown('staging');

    assert.equal(status, 0);
    assert.match(output, /staging is not up/);
  });
});
