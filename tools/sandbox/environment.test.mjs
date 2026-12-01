import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SANDBOX_DIR = dirname(fileURLToPath(import.meta.url));
const HIGHEST_SLOT = 8;
const PORTS_OTHER_STACKS_OWN = [4200, 4230, 5433, 7000, 7030];
const PORT_NAMES = [
  'BROKER_PORT',
  'SIM_PORT',
  'LEADER_PORT',
  'FOLLOWER_PORT',
  'LEADER_DATABASE_PORT',
  'FOLLOWER_DATABASE_PORT',
];

let runsDir;

// Stands in for ss, so a test never depends on what this machine happens to be listening on.
const PORTS_HELD_BY_LISTENERS =
  'is_port_listening() { [[ " $HELD_PORTS " == *" $1 "* ]]; }';

function runWithEnvironmentLibrary(script, environment = {}) {
  const result = spawnSync(
    'bash',
    [
      '-c',
      `HERE="${SANDBOX_DIR}"; source "$HERE/environment.sh"; ${PORTS_HELD_BY_LISTENERS}; ${script}`,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        TEMPESTAS_SANDBOX_RUNS: runsDir,
        ...environment,
      },
    },
  );
  return { status: result.status, output: result.stdout.trim() };
}

function readPortsOfSlot(slot) {
  const echoes = PORT_NAMES.map((portName) => `echo $${portName}`).join('; ');
  const { output } = runWithEnvironmentLibrary(
    `assign_ports_for_slot ${slot}; ${echoes}`,
  );
  return output.split('\n').map(Number);
}

function bringUpAs(name, heldPorts = []) {
  return runWithEnvironmentLibrary(
    `read_environment_name --name ${name}; claim_and_record_slot; echo $SLOT`,
    { HELD_PORTS: heldPorts.join(' ') },
  ).output;
}

describe('the sandbox environment library', () => {
  beforeEach(() => {
    runsDir = mkdtempSync(join(tmpdir(), 'sandbox-runs-'));
  });

  afterEach(() => {
    rmSync(runsDir, { recursive: true, force: true });
  });

  it('keeps the ports the default sandbox has always had', () => {
    assert.equal(bringUpAs('sandbox'), '0');
    assert.deepEqual(readPortsOfSlot(0), [1883, 7100, 7010, 7011, 5442, 5443]);
  });

  it('gives two names different slots, and each keeps its own on a second claim', () => {
    const stagingSlot = bringUpAs('staging');
    const layoutTrialSlot = bringUpAs('layout-trial');
    assert.notEqual(stagingSlot, layoutTrialSlot);
    assert.equal(bringUpAs('staging'), stagingSlot);
  });

  it('never hands the default name its slot to another name', () => {
    assert.notEqual(bringUpAs('staging'), '0');
  });

  it('skips a slot whose ports another checkout is listening on', () => {
    const [, , slotOneLeaderPort] = readPortsOfSlot(1);
    assert.equal(bringUpAs('staging', [slotOneLeaderPort]), '2');
  });

  it('moves the default name off slot 0 while another checkout holds its ports', () => {
    const [slotZeroBrokerPort] = readPortsOfSlot(0);
    assert.equal(bringUpAs('sandbox', [slotZeroBrokerPort]), '1');
  });

  it('keeps a recorded slot even while its ports are held, so up.sh can refuse', () => {
    assert.equal(bringUpAs('staging'), '1');
    const [slotOneBrokerPort] = readPortsOfSlot(1);
    assert.equal(bringUpAs('staging', [slotOneBrokerPort]), '1');
  });

  it('refuses a new name once every slot is taken', () => {
    for (let slot = 1; slot <= HIGHEST_SLOT; slot += 1) {
      bringUpAs(`trial-${slot}`);
    }
    assert.notEqual(
      runWithEnvironmentLibrary('claim_slot one-too-many').status,
      0,
    );
  });

  it('gives every slot ports no other slot or everyday stack uses', () => {
    const everyPort = [];
    for (let slot = 0; slot <= HIGHEST_SLOT; slot += 1) {
      everyPort.push(...readPortsOfSlot(slot));
    }
    assert.equal(new Set(everyPort).size, everyPort.length);
    for (const reserved of PORTS_OTHER_STACKS_OWN) {
      assert.ok(
        !everyPort.includes(reserved),
        `slot ports include ${reserved}`,
      );
    }
  });

  it('lists only the names that are up', () => {
    bringUpAs('staging');
    bringUpAs('layout-trial');
    const { output } = runWithEnvironmentLibrary('list_environment_names');
    assert.deepEqual(output.split('\n').sort(), ['layout-trial', 'staging']);
  });

  it('takes --name over TEMPESTAS_ENVIRONMENT, and that over the default', () => {
    const readName = (argumentsText, environment) =>
      runWithEnvironmentLibrary(
        `read_environment_name ${argumentsText}; echo $ENVIRONMENT_NAME`,
        environment,
      ).output;
    assert.equal(readName('', {}), 'sandbox');
    assert.equal(readName('', { TEMPESTAS_ENVIRONMENT: 'staging' }), 'staging');
    assert.equal(
      readName('--name layout-trial', { TEMPESTAS_ENVIRONMENT: 'staging' }),
      'layout-trial',
    );
  });

  it('passes on every argument but the name', () => {
    const { output } = runWithEnvironmentLibrary(
      'read_environment_name --from site.jsonl.gz --name staging --speed 2; echo "${REMAINING_ARGUMENTS[*]}"',
    );
    assert.equal(output, '--from site.jsonl.gz --speed 2');
  });

  for (const refused of ['production', 'Staging', '9lives', 'a'.repeat(33)]) {
    it(`refuses ${refused.length > 12 ? 'a 33-character name' : refused} as a name`, () => {
      const { status, output } = runWithEnvironmentLibrary(
        `read_environment_name --name ${refused}`,
      );
      assert.equal(status, 2);
      assert.match(output, /never production/);
    });
  }
});
