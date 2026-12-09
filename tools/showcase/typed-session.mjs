// Runs a typed session's steps in a pty of its own, typing at a human pace, and prints what the session shows, so tools/showcase/terminal.sh records it like any command.
// Usage: node tools/showcase/typed-session.mjs <steps file>. The step script is described in docs/Showcase.md.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as pauseFor } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { TEMPOS, planTyping } from './pacing.mjs';
import { TERMINAL_SIZE } from './terminal-session.mjs';
import { TerminalScreen } from './terminal-screen.mjs';
import {
  PULL_REQUEST_RECORDING,
  RECORDING_MODE_VARIABLE,
  describeTypedScriptRefusals,
} from './real-hosts.mjs';
import {
  KEYS,
  WAIT_SECONDS_BY_DEFAULT,
  parseTypedSteps,
} from './typed-steps.mjs';

export const SCREEN_LINES_IN_FAILURE = 6;
const MILLISECONDS_PER_SECOND = 1000;
const BEAT_BEFORE_TYPING_MILLISECONDS = 500;
const BEAT_BEFORE_ENTER_MILLISECONDS = 300;
const BEAT_BETWEEN_KEYS_MILLISECONDS = 250;
const SSH_CONNECT_SECONDS = 15;
const EXIT_GRACE_MILLISECONDS = 5000;
const LOCAL_SHELL = "exec env PS1='$ ' bash --noprofile --norc -i";
const ESCAPE = String.fromCharCode(0x1b);
const BELL = String.fromCharCode(0x07);
const ESCAPE_SEQUENCE = new RegExp(
  [
    `${ESCAPE}\\[[0-?]*[ -/]*[@-~]`,
    `${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)`,
    `${ESCAPE}[()][0-9A-Za-z]`,
    `${ESCAPE}[0-~]`,
  ].join('|'),
  'g',
);
const USAGE = 'Usage: node tools/showcase/typed-session.mjs <steps file>';

// A pty of its own, sized like terminal.sh's, so the remote side wraps lines as the video shows them.
export function buildSessionCommand(host) {
  const shell =
    host === null
      ? LOCAL_SHELL
      : `exec ssh -q -tt -o BatchMode=yes -o ConnectTimeout=${SSH_CONNECT_SECONDS} ${host}`;
  return `stty cols ${TERMINAL_SIZE.columns} rows ${TERMINAL_SIZE.rows}; ${shell}`;
}

// Checked here as well as in terminal.sh's check, since a session wrapped in another command reaches this runner unseen.
export function refuseUnlessAllowed(script, environment) {
  const isLocal =
    environment[RECORDING_MODE_VARIABLE] !== PULL_REQUEST_RECORDING;
  const refusals = describeTypedScriptRefusals(script, {
    isLocal,
    environment,
  });
  if (refusals.length > 0) {
    throw new Error(`refusing to run: ${refusals.join(' Also, ')}`);
  }
}

export function stripEscapeSequences(text) {
  return text.replace(ESCAPE_SEQUENCE, '');
}

export class TypedSession {
  constructor({ sendInput, showOutput }) {
    this.sendInput = sendInput;
    this.showOutput = showOutput;
    this.waitSeconds = WAIT_SECONDS_BY_DEFAULT;
    this.screen = new TerminalScreen(TERMINAL_SIZE);
    this.printedSinceInput = '';
    this.waiters = new Set();
    this.hasEnded = false;
  }

  receive(text) {
    this.showOutput(text);
    this.screen.write(text);
    this.printedSinceInput += text;
    this.checkWaiters();
  }

  end() {
    this.hasEnded = true;
    this.checkWaiters();
  }

  // A wait looks only at what was printed after the last key, so an earlier prompt never satisfies it.
  send(text) {
    if (this.hasEnded) throw new Error('the session ended before this step');
    this.printedSinceInput = '';
    this.sendInput(text);
  }

  waitFor(text) {
    const seconds = this.waitSeconds;
    return new Promise((resolve, reject) => {
      const waiter = {};
      const finish = (settle) => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        settle();
      };
      const giveUp = (reason) =>
        finish(() => reject(this.describeMissedWait(text, reason)));
      const timer = setTimeout(
        () => giveUp(`nothing showed it within ${seconds} s`),
        seconds * MILLISECONDS_PER_SECOND,
      );
      waiter.check = () => {
        if (this.hasShown(text)) finish(resolve);
        else if (this.hasEnded) giveUp('the session ended first');
      };
      this.waiters.add(waiter);
      waiter.check();
    });
  }

  hasShown(text) {
    return stripEscapeSequences(this.printedSinceInput).includes(text);
  }

  checkWaiters() {
    for (const waiter of [...this.waiters]) waiter.check();
  }

  describeMissedWait(text, reason) {
    const lastLines = this.screen
      .readTranscript()
      .split('\n')
      .slice(-SCREEN_LINES_IN_FAILURE)
      .map((line) => `  | ${line}`)
      .join('\n');
    return new Error(
      `gave up waiting for "${text}": ${reason}. The screen's last lines:\n${lastLines}`,
    );
  }
}

const STEP_PERFORMERS = {
  type: (step, session, context) => typeLine(step.text, session, context),
  'type-secret': (step, session, context) =>
    typeLine(readSecret(step.variable, context.environment), session, context),
  wait: (step, session) => session.waitFor(step.text),
  key: pressKey,
  pause: (step, session, context) =>
    context.pause(step.seconds * MILLISECONDS_PER_SECOND),
  timeout: (step, session) => {
    session.waitSeconds = step.seconds;
  },
};

export async function performSteps(steps, session, context) {
  for (const step of steps) {
    try {
      await STEP_PERFORMERS[step.kind](step, session, context);
    } catch (error) {
      throw new Error(`line ${step.line}, ${step.kind}: ${error.message}`);
    }
  }
}

async function typeLine(text, session, context) {
  await context.pause(BEAT_BEFORE_TYPING_MILLISECONDS);
  const typing = planTyping(text, context.tempo, context.random);
  if (typing.method === 'paste') {
    session.send(text);
  } else {
    for (const [index, character] of [...text].entries()) {
      session.send(character);
      await context.pause(typing.keystrokeDelays[index]);
    }
  }
  await context.pause(BEAT_BEFORE_ENTER_MILLISECONDS);
  session.send(KEYS.Enter);
}

async function pressKey(step, session, context) {
  for (let press = 0; press < step.count; press += 1) {
    if (press > 0) await context.pause(BEAT_BETWEEN_KEYS_MILLISECONDS);
    session.send(KEYS[step.name]);
  }
}

function readSecret(variable, environment) {
  const value = environment[variable];
  if (!value) throw new Error(`${variable} is not set in the environment`);
  return value;
}

async function runTypedSession(stepsFile) {
  const script = parseTypedSteps(readFileSync(stepsFile, 'utf8'));
  refuseUnlessAllowed(script, process.env);
  const child = spawn(
    'script',
    [
      '--quiet',
      '--return',
      '--command',
      buildSessionCommand(script.host),
      '/dev/null',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const session = new TypedSession({
    sendInput: (text) => child.stdin.write(text),
    showOutput: (text) => process.stdout.write(text),
  });
  child.stdin.on('error', () => session.end());
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text) => session.receive(text));
  const exited = new Promise((resolve) =>
    child.on('close', (code) => {
      session.end();
      resolve(code);
    }),
  );
  try {
    await performSteps(script.steps, session, {
      environment: process.env,
      tempo: TEMPOS.review,
      pause: pauseFor,
    });
  } catch (error) {
    child.kill();
    throw error;
  }
  child.stdin.end();
  const gaveUp = pauseFor(EXIT_GRACE_MILLISECONDS).then(() => {
    child.kill();
    return exited;
  });
  return (await Promise.race([exited, gaveUp])) ?? 1;
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  const [stepsFile, ...extraWords] = process.argv.slice(2);
  if (!stepsFile || extraWords.length > 0) {
    console.error(USAGE);
    process.exit(2);
  }
  runTypedSession(stepsFile)
    .then((exitCode) => process.exit(exitCode))
    .catch((error) => {
      console.error(`\r\ntyped session: ${error.message}`);
      process.exit(1);
    });
}
