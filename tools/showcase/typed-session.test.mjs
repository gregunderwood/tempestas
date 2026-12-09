import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPOS } from './pacing.mjs';
import {
  SCREEN_LINES_IN_FAILURE,
  TypedSession,
  buildSessionCommand,
  performSteps,
  refuseUnlessAllowed,
  stripEscapeSequences,
} from './typed-session.mjs';
import { KEYS, parseTypedSteps } from './typed-steps.mjs';

const TYPED_SESSION_SCRIPT = fileURLToPath(
  new URL('./typed-session.mjs', import.meta.url),
);
const STEADY_RANDOM = () => 0.5;

function createRecordingSession() {
  const sent = [];
  const session = new TypedSession({
    sendInput: (text) => sent.push(text),
    showOutput: (text) => text,
  });
  return { session, sent };
}

function createContext(overrides = {}) {
  const pauses = [];
  return {
    pauses,
    context: {
      environment: {},
      tempo: TEMPOS.review,
      random: STEADY_RANDOM,
      pause: async (milliseconds) => {
        pauses.push(milliseconds);
      },
      ...overrides,
    },
  };
}

describe('typing at a human pace', () => {
  it('types a short command a key at a time, then presses Enter', async () => {
    const { session, sent } = createRecordingSession();
    const { context, pauses } = createContext();
    await performSteps(parseTypedSteps('type ls -l').steps, session, context);
    assert.deepEqual(sent, ['l', 's', ' ', '-', 'l', KEYS.Enter]);
    const keystrokePauses = pauses.slice(1, -1);
    assert.equal(keystrokePauses.length, 'ls -l'.length);
    assert.ok(keystrokePauses.every((milliseconds) => milliseconds > 50));
  });

  it('pastes a command too long to type, then presses Enter', async () => {
    const { session, sent } = createRecordingSession();
    const { context } = createContext();
    const longCommand = `echo ${'x'.repeat(60)}`;
    await performSteps(
      parseTypedSteps(`type ${longCommand}`).steps,
      session,
      context,
    );
    assert.deepEqual(sent, [longCommand, KEYS.Enter]);
  });

  it('presses a key as many times as asked, with a beat between', async () => {
    const { session, sent } = createRecordingSession();
    const { context, pauses } = createContext();
    await performSteps(parseTypedSteps('key Down 3').steps, session, context);
    assert.deepEqual(sent, [KEYS.Down, KEYS.Down, KEYS.Down]);
    assert.equal(pauses.length, 2);
  });

  it('types a secret from the environment', async () => {
    const { session, sent } = createRecordingSession();
    const { context } = createContext({
      environment: { DEMO_PASSWORD: 'made-up' },
    });
    await performSteps(
      parseTypedSteps('type-secret DEMO_PASSWORD').steps,
      session,
      context,
    );
    assert.equal(sent.slice(0, -1).join(''), 'made-up');
  });

  it('stops at a secret that is not set, naming the line', async () => {
    const { session } = createRecordingSession();
    const { context } = createContext();
    await assert.rejects(
      performSteps(
        parseTypedSteps('pause 1\ntype-secret DEMO_PASSWORD').steps,
        session,
        context,
      ),
      /line 2, type-secret: DEMO_PASSWORD is not set/,
    );
  });

  it('pauses for the seconds asked', async () => {
    const { session } = createRecordingSession();
    const { context, pauses } = createContext();
    await performSteps(parseTypedSteps('pause 1.5').steps, session, context);
    assert.deepEqual(pauses, [1500]);
  });
});

describe('a session that has ended', () => {
  it('refuses to type into it', async () => {
    const { session } = createRecordingSession();
    const { context } = createContext();
    session.end();
    await assert.rejects(
      performSteps(parseTypedSteps('key Enter').steps, session, context),
      /line 1, key: the session ended before this step/,
    );
  });
});

describe('waiting for the screen', () => {
  it('goes on once the text is printed, through colour codes', async () => {
    const { session } = createRecordingSession();
    const waited = session.waitFor('gunderwood@taldain:~$');
    session.receive('\u001b[01;32mgunderwood@taldain');
    session.receive('\u001b[00m:~$ ');
    await waited;
  });

  it('looks only at what was printed after the last key', async () => {
    const { session } = createRecordingSession();
    session.receive('$ ');
    session.send(KEYS.Enter);
    session.waitSeconds = 0.05;
    await assert.rejects(session.waitFor('$ '), /gave up waiting for "\$ "/);
  });

  it('gives up after its timeout, naming the text and the last lines', async () => {
    const { session } = createRecordingSession();
    const { context } = createContext();
    session.receive(
      [...Array(SCREEN_LINES_IN_FAILURE + 2)]
        .map((unused, row) => `row ${row}`)
        .join('\r\n'),
    );
    await assert.rejects(
      performSteps(
        parseTypedSteps('timeout 0.05\nwait Start a new system').steps,
        session,
        context,
      ),
      (error) => {
        assert.match(
          error.message,
          /line 2, wait: gave up waiting for "Start a new system": nothing showed it within 0.05 s/,
        );
        assert.match(error.message, /\| row 7$/);
        assert.doesNotMatch(error.message, /row 1\n/);
        return true;
      },
    );
  });

  it('gives up when the session ends first', async () => {
    const { session } = createRecordingSession();
    const waited = session.waitFor('never');
    session.end();
    await assert.rejects(waited, /the session ended first/);
  });

  it('strips cursor saves and keypad modes', () => {
    assert.equal(
      stripEscapeSequences('\u001b7\u001b=ready\u001b>\u001b8'),
      'ready',
    );
  });

  it('strips colour, cursor and title sequences', () => {
    assert.equal(
      stripEscapeSequences(
        '\u001b]0;title\u0007\u001b[1;32mok\u001b[0m\u001b(B',
      ),
      'ok',
    );
  });
});

describe('where a typed session opens', () => {
  it('opens on a dev box over ssh, sized like the recording', () => {
    assert.equal(
      buildSessionCommand('taldain'),
      'stty cols 100 rows 28; exec ssh -q -tt -o BatchMode=yes -o ConnectTimeout=15 taldain',
    );
  });

  it('opens a plain local shell when no host is given', () => {
    assert.match(buildSessionCommand(null), /bash --noprofile --norc -i$/);
  });

  it('runs on the dev box only when the recording stays here', () => {
    const onTaldain = parseTypedSteps('host taldain\ntype hostname');
    refuseUnlessAllowed(onTaldain, { SHOWCASE_TERMINAL_RECORDING: 'local' });
    for (const environment of [
      { SHOWCASE_TERMINAL_RECORDING: 'pull-request' },
      {},
    ]) {
      assert.throws(
        () => refuseUnlessAllowed(onTaldain, environment),
        /refusing to run: the typed session opens on taldain, a real host, so it records only under --local/,
      );
    }
  });

  for (const host of ['elantris', 'patji', 'braize']) {
    it(`refuses ${host}, even when the recording stays here`, () => {
      assert.throws(
        () => refuseUnlessAllowed(parseTypedSteps(`host ${host}`), {}),
        new RegExp(`opens on ${host}, which is not a dev box`),
      );
    });
  }

  it('refuses a local session that types its way to a real host', () => {
    assert.throws(
      () => refuseUnlessAllowed(parseTypedSteps('type ssh elantris'), {}),
      /types the real host elantris/,
    );
  });
});

const hasScript = spawnSync('script', ['--version']).status === 0;

describe('a typed session in a real pty', { skip: !hasScript }, () => {
  it('types into a local shell and shows what it printed', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'typed-session-'));
    try {
      const stepsFile = join(workDir, 'hello.steps');
      writeFileSync(
        stepsFile,
        'wait $\ntype echo typed-$((40 + 2))\nwait typed-42\ntype exit\n',
      );
      const printed = execFileSync('node', [TYPED_SESSION_SCRIPT, stepsFile], {
        encoding: 'utf8',
        timeout: 30_000,
      });
      assert.match(printed, /echo typed-\$\(\(40 \+ 2\)\)/);
      assert.match(printed, /typed-42/);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('exits with the status the session ended with', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'typed-session-'));
    try {
      const stepsFile = join(workDir, 'fails.steps');
      writeFileSync(stepsFile, 'wait $\ntype exit 3\n');
      const run = spawnSync('node', [TYPED_SESSION_SCRIPT, stepsFile], {
        encoding: 'utf8',
        timeout: 30_000,
      });
      assert.equal(run.status, 3);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
