// Turns a command recorded by script(1) into a masked asciicast, its transcript, the Terminal comment and the manifest item, for tools/showcase/terminal.sh.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  BEARER_OR_JWT,
  COMMENT_LENGTH_AT_MOST,
  REDACTED,
  isSecretLookingName,
} from './api-examples.mjs';
import { readCapturePlan, selectEvidence } from './capture-plan.mjs';
import { TerminalScreen } from './terminal-screen.mjs';

export const TERMINAL_KIND = 'terminal';
export const TERMINAL_MARKER_PREFIX = '<!-- showcase-terminal:';
export const TERMINAL_SIZE = { columns: 100, rows: 28 };
export const TERMINAL_TYPE = 'xterm-256color';
export const PAUSE_SECONDS_AT_MOST = 2;
export const PROMPT_SECONDS = 1;
export const SHORTEST_MASKABLE_VALUE = 4;
export const REAL_HOSTS = ['elantris', 'patji', 'braize', 'taldain'];
export const SESSION_FILES = {
  cast: 'terminal.cast',
  data: 'terminal.json',
  mp4: 'terminal.mp4',
  gif: 'terminal.gif',
  poster: 'terminal.png',
  player: 'index.html',
  playerData: 'videos.json',
};

const ASCIICAST_VERSION = 2;
const MILLISECONDS_PER_SECOND = 1000;
const PROMPT = '\u001b[1;32m$\u001b[0m ';
const LINE_END = '\r\n';
const GIF_WIDTH = 800;
const TRANSCRIPT_LINES_IN_COMMENT = 200;
// Leaves room under GitHub's limit for the rest of the comment.
const TRANSCRIPT_CHARACTERS_IN_COMMENT = COMMENT_LENGTH_AT_MOST - 5_000;
const TIMING_ENTRY = /^([IO]) (\d+(?:\.\d+)?) (\d+)$/;
const EXIT_CODE_ENTRY = /^H \S+ EXIT_CODE (-?\d+)$/;
const SHELL_SAFE_WORD = /^[\w@%+=:,./-]+$/;
const ASSIGNMENT_WORD = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/;
const BACKTICK_RUN = /`+/g;
const SHORTEST_FENCE = 3;
const STREAM_TYPES = { O: 'o', I: 'i' };

const USAGE = `Usage, from tools/showcase/terminal.sh:
  terminal-session.mjs check -- <command>...
  terminal-session.mjs plan-item (--pull-request <pr> | --plan <file>) --id <id> --out <item.json>
  terminal-session.mjs convert --timing <file> --io <file> --id <id> --out-dir <dir> -- <command>...
  terminal-session.mjs report --item <item.json> --out-dir <dir> --pull-request <pr> --commit <sha> --media-url <url>`;

export function formatCommandLine(commandWords) {
  return commandWords.map(quoteForShell).join(' ');
}

function quoteForShell(word) {
  if (SHELL_SAFE_WORD.test(word)) return word;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

export function findRealHostsNamed(commandWords) {
  const commandLine = commandWords.join(' ');
  return REAL_HOSTS.filter((host) =>
    new RegExp(`\\b${host}\\b`, 'i').test(commandLine),
  );
}

// The environment's secret-looking variables, plus any NAME=value the command line itself sets.
export function findSecretVariables(environment, commandWords = []) {
  const fromEnvironment = Object.entries(environment).map(([name, value]) => ({
    name,
    value,
  }));
  const fromCommandLine = commandWords.flatMap((word) => {
    const assignment = ASSIGNMENT_WORD.exec(word);
    return assignment ? [{ name: assignment[1], value: assignment[2] }] : [];
  });
  return [...fromEnvironment, ...fromCommandLine].filter(
    (variable) => variable.value !== '' && isSecretLookingName(variable.name),
  );
}

// A value this short would mask ordinary words, so the run is refused instead of recording it.
export function findUnmaskableVariables(secretVariables) {
  return secretVariables.filter(
    (variable) => variable.value.length < SHORTEST_MASKABLE_VALUE,
  );
}

export function describeRefusals(environment, commandWords) {
  const refusals = [];
  const hosts = findRealHostsNamed(commandWords);
  if (hosts.length > 0) {
    refusals.push(
      `the command names the real host ${hosts.join(', ')}. Record against the local stack or a virtual environment instead.`,
    );
  }
  const unmaskable = findUnmaskableVariables(
    findSecretVariables(environment, commandWords),
  );
  if (unmaskable.length > 0) {
    refusals.push(
      `${unmaskable.map((variable) => variable.name).join(', ')} looks like a credential but is shorter than ${SHORTEST_MASKABLE_VALUE} characters, too short to mask. Unset it for the recording.`,
    );
  }
  return refusals;
}

// script(1)'s advanced timing log gives each chunk's delay since the one before and its length in bytes of the I/O log.
export function readScriptRecording(timingLog, ioLog) {
  let offset = ioLog.indexOf('\n') + 1;
  let seconds = 0;
  let exitCode = null;
  const decoders = { o: new TextDecoder(), i: new TextDecoder() };
  const events = [];
  for (const line of timingLog.split('\n')) {
    const exitCodeEntry = EXIT_CODE_ENTRY.exec(line);
    if (exitCodeEntry) exitCode = Number(exitCodeEntry[1]);
    const entry = TIMING_ENTRY.exec(line);
    if (!entry) continue;
    const [, stream, delay, byteCount] = entry;
    const type = STREAM_TYPES[stream];
    const bytes = ioLog.subarray(offset, offset + Number(byteCount));
    offset += Number(byteCount);
    seconds += Number(delay);
    const text = decoders[type].decode(bytes, { stream: true });
    if (text !== '') events.push({ seconds, type, text });
  }
  return { events, exitCode };
}

export function shortenPauses(
  events,
  pauseSecondsAtMost = PAUSE_SECONDS_AT_MOST,
) {
  let previousSeconds = 0;
  let shortenedSeconds = 0;
  return events.map((event) => {
    shortenedSeconds += Math.min(
      event.seconds - previousSeconds,
      pauseSecondsAtMost,
    );
    previousSeconds = event.seconds;
    return { ...event, seconds: shortenedSeconds };
  });
}

// Masked across the whole stream, so a secret split between two chunks is still caught.
export function maskSecrets(texts, secretValues) {
  const wholeText = texts.join('');
  const ranges = mergeRanges([
    ...secretValues.flatMap((value) => findOccurrences(wholeText, value)),
    ...findPatternMatches(wholeText, BEARER_OR_JWT),
  ]);
  let start = 0;
  return texts.map((text) => {
    const end = start + text.length;
    const masked = maskSpan(wholeText, start, end, ranges);
    start = end;
    return masked;
  });
}

function findOccurrences(text, value) {
  const ranges = [];
  for (
    let found = text.indexOf(value);
    found !== -1;
    found = text.indexOf(value, found + value.length)
  ) {
    ranges.push({ start: found, end: found + value.length });
  }
  return ranges;
}

function findPatternMatches(text, pattern) {
  return [...text.matchAll(new RegExp(pattern.source, 'g'))].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function mergeRanges(ranges) {
  const merged = [];
  for (const range of [...ranges].sort(
    (first, second) => first.start - second.start,
  )) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function maskSpan(wholeText, spanStart, spanEnd, ranges) {
  let masked = '';
  for (let position = spanStart; position < spanEnd; position += 1) {
    const range = ranges.find(
      (candidate) => position >= candidate.start && position < candidate.end,
    );
    if (!range) masked += wholeText[position];
    else if (position === range.start) masked += REDACTED;
  }
  return masked;
}

export function buildSession({
  id,
  commandWords,
  recording,
  environment,
  startedAt,
}) {
  const secretVariables = findSecretVariables(environment, commandWords);
  const secretValues = secretVariables.map((variable) => variable.value);
  const commandLine = maskSecrets(
    [formatCommandLine(commandWords)],
    secretValues,
  )[0];
  const outputEvents = shortenPauses(recording.events);
  const maskedTexts = maskSecrets(
    outputEvents.map((event) => event.text),
    secretValues,
  );
  const events = [
    { seconds: 0, type: 'o', text: `${PROMPT}${commandLine}${LINE_END}` },
    ...outputEvents.map((event, index) => ({
      ...event,
      seconds: roundToMilliseconds(event.seconds + PROMPT_SECONDS),
      text: maskedTexts[index],
    })),
  ];
  return {
    id,
    commandLine,
    exitCode: recording.exitCode,
    seconds: events.at(-1).seconds,
    startedAt,
    ...TERMINAL_SIZE,
    maskedVariables: listMaskedVariableNames(
      secretVariables,
      recording,
      commandWords,
    ),
    events,
    transcript: readTranscript(events),
  };
}

// Only a variable whose value was printed, or is on the command line, was masked; the rest never reached the recording.
function listMaskedVariableNames(secretVariables, recording, commandWords) {
  const rawText = [
    formatCommandLine(commandWords),
    ...recording.events.map((event) => event.text),
  ].join('\n');
  const masked = secretVariables.filter((variable) =>
    rawText.includes(variable.value),
  );
  return [...new Set(masked.map((variable) => variable.name))].sort();
}

export function readTranscript(events) {
  const screen = new TerminalScreen(TERMINAL_SIZE);
  for (const event of events) {
    if (event.type === 'o') screen.write(event.text);
  }
  return screen.readTranscript();
}

export function renderAsciicast(session) {
  const header = {
    version: ASCIICAST_VERSION,
    width: session.columns,
    height: session.rows,
    timestamp: Math.floor(
      Date.parse(session.startedAt) / MILLISECONDS_PER_SECOND,
    ),
    title: session.commandLine,
    env: { TERM: TERMINAL_TYPE },
  };
  return (
    [
      JSON.stringify(header),
      ...session.events.map((event) =>
        JSON.stringify([event.seconds, event.type, event.text]),
      ),
    ].join('\n') + '\n'
  );
}

export function describeTerminalMarker(id) {
  return `${TERMINAL_MARKER_PREFIX}${id} -->`;
}

export function describeMediaFiles(mediaUrl) {
  return {
    data: `${mediaUrl}/${SESSION_FILES.data}`,
    cast: `${mediaUrl}/${SESSION_FILES.cast}`,
    mp4: `${mediaUrl}/${SESSION_FILES.mp4}`,
    gif: `${mediaUrl}/${SESSION_FILES.gif}`,
    poster: `${mediaUrl}/${SESSION_FILES.poster}`,
    player: `${mediaUrl}/${SESSION_FILES.player}`,
  };
}

export function renderTerminalComment({ session, planItem, commit, mediaUrl }) {
  const files = describeMediaFiles(mediaUrl);
  return [
    describeTerminalMarker(session.id),
    `## Terminal: \`${session.id}\``,
    '',
    planItem.proves,
    '',
    fence('console', `$ ${session.commandLine}`),
    '',
    `Recorded at \`${commit}\` by \`tools/showcase/terminal.sh\`: ${describeRun(session)} ${describeMasking(session)}`,
    '',
    `<img src="${files.gif}" width="${GIF_WIDTH}">`,
    '',
    `**[Watch in the player](${files.player})**, with speed from 0.25× to 2× and frame stepping.`,
    '',
    `**[Download the mp4](${files.mp4})**, 1920 × 1080. The recording as an asciicast: [${SESSION_FILES.cast}](${files.cast}). The session and its whole transcript: [${SESSION_FILES.data}](${files.data}).`,
    '',
    renderTranscriptDetails(session.transcript),
    '',
  ].join('\n');
}

export function describeRun(session) {
  const exit =
    session.exitCode === null
      ? 'its exit code was not recorded'
      : `exited ${session.exitCode}`;
  return `it ran for ${formatSeconds(session.seconds)} as shown and ${exit}. A pause longer than ${PAUSE_SECONDS_AT_MOST} s is cut to ${PAUSE_SECONDS_AT_MOST} s.`;
}

export function describeMasking(session) {
  if (session.maskedVariables.length === 0) {
    return 'Nothing it printed looked like a credential.';
  }
  const names = session.maskedVariables.map((name) => `\`${name}\``).join(', ');
  return `The value of ${names}, which looks like a credential, was masked as \`${REDACTED}\` wherever it was printed.`;
}

function renderTranscriptDetails(transcript) {
  const lines = transcript.split('\n');
  const shownLines = lines.slice(-TRANSCRIPT_LINES_IN_COMMENT);
  const shownText = shownLines
    .join('\n')
    .slice(-TRANSCRIPT_CHARACTERS_IN_COMMENT);
  const isCut = shownText.length < transcript.length;
  return [
    '<details><summary>Transcript</summary>',
    '',
    ...(isCut
      ? [
          `Only its end is shown here; the whole transcript is in ${SESSION_FILES.data}.`,
          '',
        ]
      : []),
    fence('text', shownText),
    '',
    '</details>',
  ].join('\n');
}

// A fence longer than any run of backticks inside, so printed backticks cannot close it.
function fence(language, text) {
  const longestRun = Math.max(
    0,
    ...[...text.matchAll(BACKTICK_RUN)].map((run) => run[0].length),
  );
  const marks = '`'.repeat(Math.max(SHORTEST_FENCE, longestRun + 1));
  return `${marks}${language}\n${text}\n${marks}`;
}

export function buildTerminalManifestItem({
  session,
  commit,
  capturedAt,
  mediaUrl,
}) {
  return {
    id: session.id,
    kind: TERMINAL_KIND,
    commit,
    capturedAt,
    commentMarker: describeTerminalMarker(session.id),
    command: session.commandLine,
    files: describeMediaFiles(mediaUrl),
    summary: `$ ${session.commandLine}: ${formatSeconds(session.seconds)}, exit ${session.exitCode}`,
  };
}

// The player reads spec, file and steps, as it does for the walkthroughs.
export function buildPlayerData({ session, pullRequest, commit }) {
  return {
    pullRequest,
    commit,
    kind: TERMINAL_KIND,
    videos: [
      {
        spec: session.id,
        title: `$ ${session.commandLine}`,
        file: SESSION_FILES.mp4,
        steps: [{ title: 'The command starts', seconds: 0 }],
      },
    ],
  };
}

export function formatSeconds(seconds) {
  return `${(Math.round(seconds * 10) / 10).toFixed(1)} s`;
}

export function roundToMilliseconds(seconds) {
  return (
    Math.round(seconds * MILLISECONDS_PER_SECOND) / MILLISECONDS_PER_SECOND
  );
}

function checkCommand(options, commandWords) {
  const refusals = describeRefusals(process.env, commandWords);
  if (refusals.length > 0) {
    throw new Error(`refusing to record: ${refusals.join(' Also, ')}`);
  }
}

async function writePlanItem(options) {
  const plan = await readCapturePlan({
    pullRequest: options['pull-request'],
    planFile: options.plan,
  });
  const terminalItems = selectEvidence(plan, TERMINAL_KIND);
  const planItem = terminalItems.find((item) => item.id === options.id);
  if (!planItem) {
    const plannedIds =
      terminalItems.map((item) => item.id).join(', ') || 'none';
    throw new Error(
      `the plan for #${plan.issue} has no ${TERMINAL_KIND} item ${options.id}. Its ${TERMINAL_KIND} items: ${plannedIds}.`,
    );
  }
  writeJson(options.out, {
    id: planItem.id,
    proves: planItem.proves,
    issue: plan.issue,
  });
}

function convertRecording(options, commandWords) {
  const recording = readScriptRecording(
    readFileSync(options.timing, 'utf8'),
    readFileSync(options.io),
  );
  const session = buildSession({
    id: options.id,
    commandWords,
    recording,
    environment: process.env,
    startedAt: new Date().toISOString(),
  });
  writeJson(join(options['out-dir'], SESSION_FILES.data), session);
  writeFileSync(
    join(options['out-dir'], SESSION_FILES.cast),
    renderAsciicast(session),
  );
  process.stdout.write(`${session.transcript}\n`);
  if (session.maskedVariables.length > 0) {
    console.error(`terminal: masked ${session.maskedVariables.join(', ')}`);
  }
}

function writeReport(options) {
  const outDir = options['out-dir'];
  const session = readJson(join(outDir, SESSION_FILES.data));
  const planItem = readJson(options.item);
  const commit = options.commit.slice(0, 7);
  const mediaUrl = options['media-url'];
  writeFileSync(
    join(outDir, 'comment.md'),
    renderTerminalComment({ session, planItem, commit, mediaUrl }),
  );
  writeJson(join(outDir, 'manifest-items.json'), [
    buildTerminalManifestItem({
      session,
      commit,
      capturedAt: new Date().toISOString(),
      mediaUrl,
    }),
  ]);
  writeJson(
    join(outDir, SESSION_FILES.playerData),
    buildPlayerData({
      session,
      pullRequest: Number(options['pull-request']),
      commit,
    }),
  );
}

const COMMANDS = {
  check: checkCommand,
  'plan-item': writePlanItem,
  convert: convertRecording,
  report: writeReport,
};

const OPTIONS = {
  'pull-request': { type: 'string' },
  plan: { type: 'string' },
  id: { type: 'string' },
  out: { type: 'string' },
  timing: { type: 'string' },
  io: { type: 'string' },
  'out-dir': { type: 'string' },
  item: { type: 'string' },
  commit: { type: 'string' },
  'media-url': { type: 'string' },
};

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

async function main() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    options: OPTIONS,
    allowPositionals: true,
  });
  const [commandName, ...commandWords] = positionals;
  const command = COMMANDS[commandName];
  if (!command) throw new Error(USAGE);
  await command(values, commandWords);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`terminal: ${error.message}`);
    process.exit(1);
  });
}
