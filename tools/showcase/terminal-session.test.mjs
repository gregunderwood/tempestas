import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REDACTED } from './api-examples.mjs';
import {
  PAUSE_SECONDS_AT_MOST,
  PROMPT_SECONDS,
  REAL_HOSTS,
  buildPlayerData,
  buildSession,
  buildTerminalManifestItem,
  describeRefusals,
  describeTerminalMarker,
  findRealHostsNamed,
  findSecretVariables,
  formatCommandLine,
  maskSecrets,
  readScriptRecording,
  renderAsciicast,
  renderTerminalComment,
  shortenPauses,
} from './terminal-session.mjs';

const MADE_UP_TOKEN = 'made-up-demo-token-1234';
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

  it('refuses a credential too short to mask without hiding ordinary text', () => {
    assert.match(
      describeRefusals({ PIN_CODE: '12' }, ['true'])[0],
      /PIN_CODE looks like a credential but is shorter than 4 characters/,
    );
  });
});

describe('masking', () => {
  it('masks a value wherever it is printed', () => {
    assert.deepEqual(
      maskSecrets([`token=${MADE_UP_TOKEN}\r\n`], [MADE_UP_TOKEN]),
      [`token=${REDACTED}\r\n`],
    );
  });

  it('masks a value split between two chunks of output', () => {
    const masked = maskSecrets(
      [`a ${MADE_UP_TOKEN.slice(0, 6)}`, `${MADE_UP_TOKEN.slice(6)} b`],
      [MADE_UP_TOKEN],
    );
    assert.equal(masked.join(''), `a ${REDACTED} b`);
    assert.doesNotMatch(masked.join(''), /demo/);
  });

  it('masks a bearer token even when no variable holds it', () => {
    assert.deepEqual(maskSecrets(['Authorization: Bearer abc.def'], []), [
      `Authorization: ${REDACTED}`,
    ]);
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
});
