// Reads a typed session's step script, for tools/showcase/typed-session.mjs and the host rule in recording-rules.mjs.

export const WAIT_SECONDS_BY_DEFAULT = 30;
export const KEYS = {
  Enter: '\r',
  Tab: '\t',
  Space: ' ',
  Escape: '\u001b',
  Backspace: '\u007f',
  Up: '\u001b[A',
  Down: '\u001b[B',
  Right: '\u001b[C',
  Left: '\u001b[D',
  'Ctrl-C': '\u0003',
  'Ctrl-D': '\u0004',
};

const COMMENT = /^\s*#/;
const STEP_LINE = /^(\S+)(?:\s+(.*))?$/;
const POSITIVE_NUMBER = /^\d+(?:\.\d+)?$/;
const WHOLE_NUMBER = /^[1-9]\d*$/;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST_NAME = /^[a-z0-9][a-z0-9.-]*$/;

const STEP_READERS = {
  host: readHost,
  type: readType,
  'type-secret': readTypeSecret,
  wait: readWait,
  key: readKey,
  pause: readPause,
  timeout: readTimeout,
};

export function parseTypedSteps(text) {
  let host = null;
  const steps = [];
  text.split('\n').forEach((rawLine, index) => {
    const line = rawLine.trimEnd();
    if (line.trim() === '' || COMMENT.test(line)) return;
    const lineNumber = index + 1;
    const [, keyword, argument = ''] = STEP_LINE.exec(line.trimStart());
    if (!Object.hasOwn(STEP_READERS, keyword)) {
      failOnLine(
        lineNumber,
        `unknown step "${keyword}". Steps: ${Object.keys(STEP_READERS).join(', ')}`,
      );
    }
    const step = {
      ...STEP_READERS[keyword](argument, lineNumber),
      line: lineNumber,
    };
    if (step.kind !== 'host') {
      steps.push(step);
      return;
    }
    if (host !== null) failOnLine(lineNumber, 'a session has one host');
    if (steps.length > 0) {
      failOnLine(lineNumber, 'the host comes before the first step');
    }
    host = step.name;
  });
  return { host, steps };
}

export function listTypedTexts(script) {
  return script.steps
    .filter((step) => step.kind === 'type')
    .map((step) => step.text);
}

export function listTypedSecrets(script) {
  return script.steps
    .filter((step) => step.kind === 'type-secret')
    .map((step) => step.variable);
}

function readHost(argument, lineNumber) {
  if (!HOST_NAME.test(argument)) {
    failOnLine(lineNumber, `"${argument}" is not a host name`);
  }
  return { kind: 'host', name: argument };
}

function readType(argument, lineNumber) {
  requireArgument(argument, lineNumber, 'type needs the text to type');
  return { kind: 'type', text: argument };
}

function readTypeSecret(argument, lineNumber) {
  if (!VARIABLE_NAME.test(argument)) {
    failOnLine(
      lineNumber,
      'type-secret needs the name of the environment variable that holds the text',
    );
  }
  return { kind: 'type-secret', variable: argument };
}

function readWait(argument, lineNumber) {
  requireArgument(argument, lineNumber, 'wait needs the text to wait for');
  return { kind: 'wait', text: argument };
}

function readKey(argument, lineNumber) {
  const [name, count = '1', ...rest] = argument.split(/\s+/);
  if (
    !Object.hasOwn(KEYS, name) ||
    rest.length > 0 ||
    !WHOLE_NUMBER.test(count)
  ) {
    failOnLine(
      lineNumber,
      `key needs a key and an optional count, such as "key Down 2". Keys: ${Object.keys(KEYS).join(', ')}`,
    );
  }
  return { kind: 'key', name, count: Number(count) };
}

function readPause(argument, lineNumber) {
  return { kind: 'pause', seconds: readSeconds(argument, lineNumber, 'pause') };
}

function readTimeout(argument, lineNumber) {
  return {
    kind: 'timeout',
    seconds: readSeconds(argument, lineNumber, 'timeout'),
  };
}

function readSeconds(argument, lineNumber, keyword) {
  if (!POSITIVE_NUMBER.test(argument) || Number(argument) === 0) {
    failOnLine(lineNumber, `${keyword} needs a number of seconds above 0`);
  }
  return Number(argument);
}

function requireArgument(argument, lineNumber, message) {
  if (argument.trim() === '') failOnLine(lineNumber, message);
}

function failOnLine(lineNumber, message) {
  throw new Error(`line ${lineNumber}: ${message}`);
}
