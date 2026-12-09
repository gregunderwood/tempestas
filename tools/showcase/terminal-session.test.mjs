import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REDACTED } from './api-examples.mjs';
import { REAL_HOSTS, findRealHostsNamed } from './recording-rules.mjs';
import {
  PAUSE_SECONDS_AT_MOST,
  PROMPT_SECONDS,
  buildPlayerData,
  buildSession,
  buildTerminalManifestItem,
  describeMasking,
  describeRefusals,
  describeTerminalMarker,
  findSecretVariables,
  formatCommandLine,
  formatMaskedCommandLine,
  maskSecrets,
  readScriptRecording,
  renderAsciicast,
  renderTerminalComment,
  shortenPauses,
} from './terminal-session.mjs';

const MADE_UP_TOKEN = 'made-up-demo-token-1234';
const DEMO_TOKEN_VARIABLE = { name: 'DEMO_TOKEN', value: MADE_UP_TOKEN };
const MEDIA = 'https://media.example/pr/312/abc1234-20261208T000000Z';

// Shaped as script(1) writes them with --logging-format advanced: a header line, then the bytes each timing entry counts.
function buildScriptLogs(chunks, exitCode = 0) {
  const header = 'Script started on 2026-12-08 [COMMAND="x"]\n';
  const timingLines = [
    'H 0.000000 START_TIME 2026-12-08 15:52:15-07:00',
    ...chunks.map(
      (chunk) => `O ${chunk.delay.toFixed(6)} ${Buffer.byteLength(chunk.text)}`,
    ),
    `H 0.000000 EXIT_CODE ${exitCode}`,
  ];
  return {
    timingLog: timingLines.join('\n') + '\n',
    ioLog: Buffer.from(
      header + chunks.map((chunk) => chunk.text).join('') + '\nScript done\n',
    ),
  };
}

function recordChunks(chunks, exitCode) {
  const { timingLog, ioLog } = buildScriptLogs(chunks, exitCode);
  return readScriptRecording(timingLog, ioLog);
}

describe('refusing a command that names a real host', () => {
  it('refuses each real host, in any case and inside an address', () => {
    for (const host of REAL_HOSTS) {
      assert.deepEqual(
        findRealHostsNamed(['ssh', `pi@${host.toUpperCase()}.local`]),
        [host],
      );
    }
  });

  it('lets a command that names no real host through', () => {
    assert.deepEqual(
      findRealHostsNamed(['tools/sandbox/up.sh', '--name', 'sim-pi']),
      [],
    );
    assert.deepEqual(describeRefusals({}, ['printenv', 'HOME']), []);
  });

  it('says why it refuses', () => {
    assert.match(
      describeRefusals({}, ['mosquitto_sub', '-h', 'elantris'])[0],
      /names the real host elantris/,
    );
  });
});

describe('finding values that look like credentials', () => {
  it('finds a variable whose name has a secret word, and skips the rest', () => {
    const found = findSecretVariables({
      SHOWCASE_DEMO_TOKEN: MADE_UP_TOKEN,
      MQTT_PASSWORD: 'made-up-password',
      HOME: '/home/someone',
      EMPTY_SECRET: '',
    });
    assert.deepEqual(
      found.map((variable) => variable.name),
      ['SHOWCASE_DEMO_TOKEN', 'MQTT_PASSWORD'],
    );
  });

  it('finds one the command line sets for itself', () => {
    const found = findSecretVariables({}, [
      'env',
      'API_KEY=made-up-key',
      'true',
    ]);
    assert.deepEqual(found, [{ name: 'API_KEY', value: 'made-up-key' }]);
  });

  it('takes assignments only from the words before the command, past env options', () => {
    const found = findSecretVariables({}, [
      'env',
      '-u',
      'HOME',
      'API_KEY=made-up-key',
      'sh',
      '-c',
      'DEMO_TOKEN=made-up-script-value; echo "$DEMO_TOKEN"',
    ]);
    assert.deepEqual(found, [{ name: 'API_KEY', value: 'made-up-key' }]);
  });

  it('refuses a credential set inside a script, where it cannot be masked', () => {
    assert.match(
      describeRefusals({}, [
        'sh',
        '-c',
        'DEMO_TOKEN=made-up-script-value; echo "token is $DEMO_TOKEN"',
      ])[0],
      /DEMO_TOKEN is set inside the command, where its value cannot be masked\. Pass it as env NAME=value/,
    );
  });

  it('lets a script use a credential passed through env before it', () => {
    assert.deepEqual(
      describeRefusals({}, [
        'env',
        `DEMO_TOKEN=${MADE_UP_TOKEN}`,
        'sh',
        '-c',
        'echo "token is $DEMO_TOKEN"; curl --api-key=placeholder localhost',
      ]),
      [],
    );
  });

  it('refuses a credential too short to mask without hiding ordinary text', () => {
    assert.match(
      describeRefusals({ PIN_CODE: '12' }, ['true'])[0],
      /PIN_CODE looks like a credential but is shorter than 4 characters/,
    );
  });
});

describe('masking', () => {
  it('masks a value wherever it is printed, and names its variable', () => {
    const masked = maskSecrets(
      [`token=${MADE_UP_TOKEN}\r\n`],
      [DEMO_TOKEN_VARIABLE],
    );
    assert.deepEqual(masked.texts, [`token=${REDACTED}\r\n`]);
    assert.deepEqual(masked.maskedVariables, ['DEMO_TOKEN']);
    assert.deepEqual(masked.maskedPatterns, []);
  });

  it('masks and names a value split between two chunks of output', () => {
    const masked = maskSecrets(
      [`a ${MADE_UP_TOKEN.slice(0, 6)}`, `${MADE_UP_TOKEN.slice(6)} b`],
      [DEMO_TOKEN_VARIABLE],
    );
    assert.equal(masked.texts.join(''), `a ${REDACTED} b`);
    assert.doesNotMatch(masked.texts.join(''), /demo/);
    assert.deepEqual(masked.maskedVariables, ['DEMO_TOKEN']);
  });

  it('names no variable whose value was never printed', () => {
    const masked = maskSecrets(['nothing secret\r\n'], [DEMO_TOKEN_VARIABLE]);
    assert.deepEqual(masked.maskedVariables, []);
    assert.deepEqual(masked.maskedPatterns, []);
  });

  it('masks and names a bearer token even when no variable holds it', () => {
    const masked = maskSecrets(['Authorization: Bearer abc.def'], []);
    assert.deepEqual(masked.texts, [`Authorization: ${REDACTED}`]);
    assert.deepEqual(masked.maskedPatterns, ['a bearer token or JWT']);
  });

  it('masks and names a JWT split between two chunks', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.c2lnbmF0dXJl';
    const masked = maskSecrets([`jwt ${jwt.slice(0, 10)}`, jwt.slice(10)], []);
    assert.equal(masked.texts.join(''), `jwt ${REDACTED}`);
    assert.deepEqual(masked.maskedPatterns, ['a bearer token or JWT']);
  });

  it('masks the password in a URL and keeps its user and host', () => {
    const masked = maskSecrets(
      ['MQTT_URL=mqtt://demo:made-up-pass@localhost:1883\r\n'],
      [],
    );
    assert.deepEqual(masked.texts, [
      `MQTT_URL=mqtt://demo:${REDACTED}@localhost:1883\r\n`,
    ]);
    assert.deepEqual(masked.maskedPatterns, ['a password in a URL']);
  });
});

describe('describing what was masked', () => {
  const nothingMasked = { maskedVariables: [], maskedPatterns: [] };

  it('says nothing looked like a credential only when nothing was masked', () => {
    assert.equal(
      describeMasking(nothingMasked),
      'Nothing it printed looked like a credential.',
    );
  });

  it('names a token found without a variable', () => {
    assert.equal(
      describeMasking({
        ...nothingMasked,
        maskedPatterns: ['a bearer token or JWT', 'a password in a URL'],
      }),
      `A bearer token or JWT and a password in a URL in the recording were masked as \`${REDACTED}\`.`,
    );
  });

  it('names the variables first, then the tokens', () => {
    assert.match(
      describeMasking({
        maskedVariables: ['DEMO_TOKEN'],
        maskedPatterns: ['a password in a URL'],
      }),
      /^The value of `DEMO_TOKEN`.*printed\. A password in a URL in the recording was masked/,
    );
  });
});

describe('reading what script(1) recorded', () => {
  it('reads each chunk at its time since the start, and the exit code', () => {
    const recording = recordChunks(
      [
        { delay: 0.01, text: 'one\r\n' },
        { delay: 0.5, text: 'two\r\n' },
      ],
      3,
    );
    assert.deepEqual(
      recording.events.map((event) => [event.seconds, event.text]),
      [
        [0.01, 'one\r\n'],
        [0.51, 'two\r\n'],
      ],
    );
    assert.equal(recording.exitCode, 3);
  });

  it('keeps a character whose bytes are split between chunks whole', () => {
    const { timingLog, ioLog } = buildScriptLogs([
      { delay: 0, text: '°C\r\n' },
    ]);
    const splitTiming = timingLog.replace(
      'O 0.000000 5',
      'O 0.000000 1\nO 0.000000 4',
    );
    const recording = readScriptRecording(splitTiming, ioLog);
    assert.equal(
      recording.events.map((event) => event.text).join(''),
      '°C\r\n',
    );
  });
});

describe('shortening pauses', () => {
  it(`cuts a pause longer than ${PAUSE_SECONDS_AT_MOST} s to ${PAUSE_SECONDS_AT_MOST} s and keeps the rest`, () => {
    const shortened = shortenPauses([
      { seconds: 0.5, type: 'o', text: 'a' },
      { seconds: 30.5, type: 'o', text: 'b' },
      { seconds: 31, type: 'o', text: 'c' },
    ]);
    assert.deepEqual(
      shortened.map((event) => event.seconds),
      [0.5, 0.5 + PAUSE_SECONDS_AT_MOST, 1 + PAUSE_SECONDS_AT_MOST],
    );
  });
});

describe('a recorded session', () => {
  const session = buildSession({
    id: 'credentials-masked',
    commandWords: ['printenv', 'SHOWCASE_DEMO_TOKEN'],
    recording: recordChunks([{ delay: 0.02, text: `${MADE_UP_TOKEN}\r\n` }]),
    environment: { SHOWCASE_DEMO_TOKEN: MADE_UP_TOKEN, HOME: '/home/someone' },
    startedAt: '2026-12-08T00:00:00Z',
  });

  it('opens with the command at a prompt, then what it printed', () => {
    assert.ok(
      session.events[0].text.endsWith(
        '$\u001b[0m printenv SHOWCASE_DEMO_TOKEN\r\n',
      ),
    );
    assert.equal(session.events[1].seconds, PROMPT_SECONDS + 0.02);
    assert.equal(
      session.transcript,
      `$ printenv SHOWCASE_DEMO_TOKEN\n${REDACTED}`,
    );
  });

  it('never holds the credential, and names the variable it masked', () => {
    assert.doesNotMatch(JSON.stringify(session), new RegExp(MADE_UP_TOKEN));
    assert.doesNotMatch(renderAsciicast(session), new RegExp(MADE_UP_TOKEN));
    assert.deepEqual(session.maskedVariables, ['SHOWCASE_DEMO_TOKEN']);
  });

  it('opens a typed session on its own prompt, masking what it typed', () => {
    const typedSession = buildSession({
      id: 'typed-session',
      commandWords: ['node', 'tools/showcase/typed-session.mjs', 'x.steps'],
      recording: recordChunks([
        { delay: 0.5, text: 'gunderwood@taldain:~$ ' },
        { delay: 0.1, text: `${MADE_UP_TOKEN}\r\n` },
      ]),
      environment: { SHOWCASE_DEMO_TOKEN: MADE_UP_TOKEN },
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.equal(typedSession.events[0].seconds, 0.5);
    assert.equal(typedSession.transcript, `gunderwood@taldain:~$ ${REDACTED}`);
  });

  it('masks a credential set on the command line itself', () => {
    const typed = buildSession({
      id: 'typed',
      commandWords: ['env', `API_TOKEN=${MADE_UP_TOKEN}`, 'true'],
      recording: recordChunks([]),
      environment: {},
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.equal(typed.commandLine, `env API_TOKEN=${REDACTED} true`);
    assert.deepEqual(typed.maskedVariables, ['API_TOKEN']);
  });

  it('masks a multi-line credential printed with the line ends the pty writes', () => {
    const madeUpKey =
      '-----BEGIN MADE-UP KEY-----\nmadeupkeylineone\nmadeupkeylinetwo\n-----END MADE-UP KEY-----';
    const multiLine = buildSession({
      id: 'multi-line',
      commandWords: ['printenv', 'DEMO_PRIVATE_KEY'],
      recording: recordChunks([
        { delay: 0.01, text: `${madeUpKey.replaceAll('\n', '\r\n')}\r\n` },
      ]),
      environment: { DEMO_PRIVATE_KEY: madeUpKey },
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.doesNotMatch(JSON.stringify(multiLine), /madeupkeyline/);
    assert.doesNotMatch(renderAsciicast(multiLine), /madeupkeyline/);
    assert.deepEqual(multiLine.maskedVariables, ['DEMO_PRIVATE_KEY']);
  });

  it('keeps a script that opens with an assignment whole, naming nothing it did not mask', () => {
    const script =
      'DEMO_TOKEN=made-up-script-value; echo "token is $DEMO_TOKEN"';
    const scripted = buildSession({
      id: 'scripted',
      commandWords: ['sh', '-c', script],
      recording: recordChunks([]),
      environment: {},
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.equal(scripted.commandLine, formatCommandLine(['sh', '-c', script]));
    assert.deepEqual(scripted.maskedVariables, []);
  });

  it('masks a credential with an apostrophe set on the command line', () => {
    const quoted = buildSession({
      id: 'quoted',
      commandWords: ["FOO_TOKEN=made-up'value", 'printenv', 'FOO_TOKEN'],
      recording: recordChunks([]),
      environment: {},
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.equal(
      quoted.commandLine,
      `FOO_TOKEN=${REDACTED} printenv FOO_TOKEN`,
    );
    assert.doesNotMatch(JSON.stringify(quoted), /made-up/);
    assert.deepEqual(quoted.maskedVariables, ['FOO_TOKEN']);
  });

  it('names a credential that was printed split across two chunks', () => {
    const split = buildSession({
      id: 'split',
      commandWords: ['printenv', 'DEMO_TOKEN'],
      recording: recordChunks([
        { delay: 0.01, text: MADE_UP_TOKEN.slice(0, 4) },
        { delay: 0.01, text: `${MADE_UP_TOKEN.slice(4)}\r\n` },
      ]),
      environment: { DEMO_TOKEN: MADE_UP_TOKEN },
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.equal(split.transcript, `$ printenv DEMO_TOKEN\n${REDACTED}`);
    assert.deepEqual(split.maskedVariables, ['DEMO_TOKEN']);
  });

  it('names a bearer token and a URL password it printed', () => {
    const printed = buildSession({
      id: 'tokens',
      commandWords: ['./show-config'],
      recording: recordChunks([
        { delay: 0.01, text: 'Authorization: Bearer abc.def\r\n' },
        { delay: 0.01, text: 'mqtt://demo:made-up-pass@localhost\r\n' },
      ]),
      environment: {},
      startedAt: '2026-12-08T00:00:00Z',
    });
    assert.doesNotMatch(JSON.stringify(printed), /abc\.def|made-up-pass/);
    assert.deepEqual(printed.maskedVariables, []);
    assert.deepEqual(printed.maskedPatterns, [
      'a bearer token or JWT',
      'a password in a URL',
    ]);
  });

  it('writes an asciicast v2: a header line, then one event a line', () => {
    const [header, ...events] = renderAsciicast(session).trimEnd().split('\n');
    assert.deepEqual(JSON.parse(header), {
      version: 2,
      width: 100,
      height: 28,
      timestamp: 1796688000,
      title: 'printenv SHOWCASE_DEMO_TOKEN',
      env: { TERM: 'xterm-256color' },
    });
    assert.deepEqual(JSON.parse(events[1]), [
      PROMPT_SECONDS + 0.02,
      'o',
      `${REDACTED}\r\n`,
    ]);
  });

  it('is posted as one Terminal comment marked with its plan id', () => {
    const comment = renderTerminalComment({
      session,
      planItem: {
        id: 'credentials-masked',
        proves: 'A credential never reaches the recording.',
      },
      commit: 'abc1234',
      mediaUrl: MEDIA,
    });
    assert.ok(comment.startsWith(describeTerminalMarker('credentials-masked')));
    assert.match(comment, /^## Terminal: `credentials-masked`$/m);
    assert.match(comment, /A credential never reaches the recording\./);
    assert.match(comment, /```console\n\$ printenv SHOWCASE_DEMO_TOKEN\n```/);
    assert.match(comment, /Recorded at `abc1234`.*exited 0/);
    assert.match(
      comment,
      /The value of `SHOWCASE_DEMO_TOKEN`, which looks like a credential, was masked/,
    );
    assert.match(comment, new RegExp(`<img src="${MEDIA}/terminal.gif"`));
    assert.match(
      comment,
      new RegExp(`\\[Watch in the player\\]\\(${MEDIA}/index.html\\)`),
    );
    assert.match(
      comment,
      new RegExp(`\\[Download the mp4\\]\\(${MEDIA}/terminal.mp4\\)`),
    );
    assert.match(
      comment,
      new RegExp(`\\[terminal.json\\]\\(${MEDIA}/terminal.json\\)`),
    );
  });

  it('fences a transcript that prints backticks with a longer fence', () => {
    const comment = renderTerminalComment({
      session: { ...session, transcript: '```json\n{}\n```' },
      planItem: { proves: 'x' },
      commit: 'abc1234',
      mediaUrl: MEDIA,
    });
    assert.match(comment, /````text\n```json\n\{\}\n```\n````/);
  });

  it('records its manifest item under the plan id', () => {
    const item = buildTerminalManifestItem({
      session,
      commit: 'abc1234',
      capturedAt: '2026-12-08T00:00:01Z',
      mediaUrl: MEDIA,
    });
    assert.equal(item.id, 'credentials-masked');
    assert.equal(item.kind, 'terminal');
    assert.equal(
      item.commentMarker,
      '<!-- showcase-terminal:credentials-masked -->',
    );
    assert.equal(item.command, 'printenv SHOWCASE_DEMO_TOKEN');
    assert.deepEqual(Object.keys(item.files).sort(), [
      'cast',
      'data',
      'gif',
      'mp4',
      'player',
      'poster',
    ]);
  });

  it('gives the player one video, labelled for a terminal', () => {
    const playerData = buildPlayerData({
      session,
      pullRequest: 312,
      commit: 'abc1234',
    });
    assert.equal(playerData.kind, 'terminal');
    assert.equal(playerData.videos[0].file, 'terminal.mp4');
    assert.equal(playerData.videos[0].title, '$ printenv SHOWCASE_DEMO_TOKEN');
  });
});

describe('quoting the command line', () => {
  it('quotes only the words a shell would split', () => {
    assert.equal(
      formatCommandLine(['node', 'x.mjs', 'two words', "it's"]),
      `node x.mjs 'two words' 'it'\\''s'`,
    );
  });

  it('masks a word before quoting it, keeping the rest of the word quoted', () => {
    const masked = formatMaskedCommandLine(
      ['echo', `two ${MADE_UP_TOKEN}`],
      [DEMO_TOKEN_VARIABLE],
    );
    assert.equal(masked.commandLine, `echo 'two ${REDACTED}'`);
    assert.deepEqual(masked.maskedVariables, ['DEMO_TOKEN']);
  });
});

describe('the host rule for a typed session', () => {
  const TYPED_COMMAND = [
    'node',
    'tools/showcase/typed-session.mjs',
    'install.steps',
  ];

  function describeTypedRefusals(
    steps,
    { isLocal = true, environment = {} } = {},
  ) {
    return describeRefusals(environment, TYPED_COMMAND, {
      isLocal,
      readStepsFile: () => steps,
    });
  }

  it('records a session on the dev box under --local', () => {
    assert.deepEqual(
      describeTypedRefusals('host taldain\ntype hostname\n'),
      [],
    );
  });

  it('refuses the dev box without --local', () => {
    assert.match(
      describeTypedRefusals('host taldain\n', { isLocal: false }).join(' '),
      /opens on taldain, a real host, so it records only under --local/,
    );
  });

  for (const host of ['elantris', 'patji', 'braize']) {
    it(`refuses a session on ${host}, even under --local`, () => {
      assert.match(
        describeTypedRefusals(`host ${host}\n`).join(' '),
        new RegExp(`opens on ${host}, which is not a dev box`),
      );
    });
  }

  it('refuses typing the name of another real host', () => {
    assert.match(
      describeTypedRefusals('host taldain\ntype ssh elantris\n').join(' '),
      /types the real host elantris/,
    );
  });

  it('records a local session anywhere', () => {
    assert.deepEqual(
      describeTypedRefusals('type ls\n', { isLocal: false }),
      [],
    );
  });

  it('lets the steps file be named after the dev box', () => {
    assert.deepEqual(
      describeRefusals(
        {},
        ['node', 'tools/showcase/typed-session.mjs', 'taldain-install.steps'],
        {
          isLocal: true,
          readStepsFile: () => 'host taldain\n',
        },
      ),
      [],
    );
  });

  it('refuses a credential typed in clear', () => {
    assert.match(
      describeTypedRefusals('type export MQTT_PASSWORD=made-up\n').join(' '),
      /types a value for MQTT_PASSWORD, where it cannot be masked/,
    );
  });

  it('refuses a typed secret whose name would not be masked', () => {
    assert.match(
      describeTypedRefusals('type-secret GREETING\n', {
        environment: { GREETING: 'hello there' },
      }).join(' '),
      /GREETING, which does not look like a credential/,
    );
  });

  it('refuses a typed secret that is not set', () => {
    assert.match(
      describeTypedRefusals('type-secret DEMO_PASSWORD\n').join(' '),
      /DEMO_PASSWORD, which is not set/,
    );
  });

  it('records a typed secret that will be masked', () => {
    assert.deepEqual(
      describeTypedRefusals('type-secret DEMO_PASSWORD\n', {
        environment: { DEMO_PASSWORD: 'made-up-password' },
      }),
      [],
    );
  });

  it('refuses a steps file it cannot read, naming it', () => {
    assert.deepEqual(
      describeRefusals({}, TYPED_COMMAND, {
        readStepsFile: () => {
          throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        },
      }),
      ['cannot read the steps file install.steps (ENOENT).'],
    );
  });

  it('refuses a command that sets where the recording goes', () => {
    assert.match(
      describeRefusals(
        {},
        [
          'env',
          'SHOWCASE_TERMINAL_RECORDING=local',
          'node',
          'tools/showcase/typed-session.mjs',
          'install.steps',
        ],
        { readStepsFile: () => 'host taldain\n' },
      ).join(' '),
      /sets SHOWCASE_TERMINAL_RECORDING, which only terminal.sh sets/,
    );
  });

  it('refuses a typed secret whose value names a real host', () => {
    assert.match(
      describeTypedRefusals('type-secret DEMO_PASSWORD\n', {
        environment: { DEMO_PASSWORD: 'ssh-to-elantris' },
      }).join(' '),
      /DEMO_PASSWORD, whose value names the real host elantris/,
    );
  });

  it('refuses a typed session that names no steps file', () => {
    assert.deepEqual(
      describeRefusals({}, ['node', 'tools/showcase/typed-session.mjs']),
      ['the typed session names no steps file.'],
    );
  });
});
