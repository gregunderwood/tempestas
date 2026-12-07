// Voices each slide's narration with Amazon Polly, one clip per slide named by its words and voice, so a republish voices only words that changed.
// Usage, from tools/showcase/present.sh and reel.sh:
//   narration-audio.mjs <pr> --local             voice into dist/showcase/<pr>/deck/narration/, rendering muted where Polly cannot be reached
//   narration-audio.mjs <pr> <deck url base>     the same, reusing a clip the published deck already has, and failing if Polly cannot be reached

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitSentences, toPlainText } from './markdown-text.mjs';
import {
  NARRATION_FILE,
  readNarratedStoryboard,
  warnOfOrphanedEdits,
} from './narration.mjs';
import { manifestPath } from './showcase-manifest.mjs';

// Ruth is Polly's newest US neural voice: warm and conversational, so a briefing sounds like a person walking someone through it.
export const POLLY_VOICE = { voiceId: 'Ruth', engine: 'neural' };
export const POLLY_REGION = 'ca-central-1';
export const POLLY_DOLLARS_PER_MILLION_CHARACTERS = 16;
export const NARRATION_FOLDER = 'narration';

const CLIP_EXTENSION = '.mp3';
const CLIP_KEY_LENGTH = 16;
const POLLY_OUTPUT_FORMAT = 'mp3';
// Polly bills and accepts at most 3000 characters of plain text a request.
const POLLY_CHARACTERS_PER_REQUEST_AT_MOST = 3000;
const CHARACTERS_PER_MILLION = 1_000_000;
const LOCAL_OPTION = '--local';
const DECK_FOLDER = 'deck';

const USAGE = `Usage, from tools/showcase/present.sh and reel.sh:
  narration-audio.mjs <pr> --local
  narration-audio.mjs <pr> <deck url base>`;

export function readSpokenText(scene) {
  return toPlainText(scene.narration ?? '');
}

export function computeClipKey(spokenText, voice = POLLY_VOICE) {
  return createHash('sha256')
    .update(JSON.stringify([voice.engine, voice.voiceId, spokenText]))
    .digest('hex')
    .slice(0, CLIP_KEY_LENGTH);
}

export function describeClipPath(spokenText, voice = POLLY_VOICE) {
  return `${NARRATION_FOLDER}/${computeClipKey(spokenText, voice)}${CLIP_EXTENSION}`;
}

export function listNarratedScenes(storyboard, voice = POLLY_VOICE) {
  return storyboard.scenes
    .map((scene) => ({ sceneId: scene.id, spokenText: readSpokenText(scene) }))
    .filter(({ spokenText }) => spokenText !== '')
    .map((narratedScene) => ({
      ...narratedScene,
      clip: describeClipPath(narratedScene.spokenText, voice),
    }));
}

// Only a clip voiced from the scene's words as they are now is linked, so an edited slide never plays its old words.
export function findVoicedClips(storyboard, deckDir, voice = POLLY_VOICE) {
  return Object.fromEntries(
    listNarratedScenes(storyboard, voice)
      .filter(({ clip }) => existsSync(join(deckDir, clip)))
      .map(({ sceneId, clip }) => [sceneId, clip]),
  );
}

export function countPollyCharacters(spokenText) {
  return [...spokenText].length;
}

export function priceVoicing(characters) {
  return (
    (characters * POLLY_DOLLARS_PER_MILLION_CHARACTERS) / CHARACTERS_PER_MILLION
  );
}

// Polly refuses a request over its limit, so long narration is voiced a few sentences at a time and the clips joined.
export function splitForPolly(spokenText) {
  const requests = [];
  let current = '';
  for (const sentence of splitSentences(spokenText)) {
    const longer = current ? `${current} ${sentence}` : sentence;
    if (countPollyCharacters(longer) <= POLLY_CHARACTERS_PER_REQUEST_AT_MOST) {
      current = longer;
      continue;
    }
    if (current) requests.push(current);
    current = sentence.slice(0, POLLY_CHARACTERS_PER_REQUEST_AT_MOST);
  }
  if (current) requests.push(current);
  return requests;
}

// synthesize and fetchPublishedClip are passed in, so a spec can stand in for Polly and the bucket.
export async function voiceNarration({
  storyboard,
  deckDir,
  deckUrlBase = null,
  synthesize = synthesizeWithPolly,
  fetchPublishedClip = fetchClip,
  voice = POLLY_VOICE,
  isSilenceAllowed = false,
}) {
  const narratedScenes = listNarratedScenes(storyboard, voice);
  mkdirSync(join(deckDir, NARRATION_FOLDER), { recursive: true });
  const outcome = {
    voice,
    voiced: [],
    reusedHere: [],
    reusedFromBucket: [],
    unvoiced: [],
    characters: 0,
  };
  for (const narratedScene of narratedScenes) {
    const clipFile = join(deckDir, narratedScene.clip);
    if (existsSync(clipFile)) {
      outcome.reusedHere.push(narratedScene.sceneId);
      continue;
    }
    const publishedClip = deckUrlBase
      ? await fetchPublishedClip(`${deckUrlBase}/${narratedScene.clip}`)
      : null;
    if (publishedClip) {
      writeFileSync(clipFile, publishedClip);
      outcome.reusedFromBucket.push(narratedScene.sceneId);
      continue;
    }
    if (outcome.unvoiced.length > 0) {
      outcome.unvoiced.push(narratedScene.sceneId);
      continue;
    }
    try {
      await synthesize({
        spokenText: narratedScene.spokenText,
        voice,
        outputFile: clipFile,
      });
    } catch (error) {
      if (!isSilenceAllowed) throw error;
      console.warn(
        `warning: Polly could not voice ${narratedScene.sceneId}, so it and the slides after it stay muted: ${error.message}`,
      );
      outcome.unvoiced.push(narratedScene.sceneId);
      continue;
    }
    outcome.voiced.push(narratedScene.sceneId);
    outcome.characters += countPollyCharacters(narratedScene.spokenText);
  }
  removeUnusedClips(deckDir, narratedScenes);
  return outcome;
}

export function describeVoicing(outcome) {
  const reusedCount =
    outcome.reusedHere.length + outcome.reusedFromBucket.length;
  const lines = [
    `Voice: ${outcome.voice.voiceId} (${outcome.voice.engine}), from Amazon Polly in ${POLLY_REGION}.`,
    `Clips: ${outcome.voiced.length} voiced, ${reusedCount} reused (${outcome.reusedHere.length} already here, ${outcome.reusedFromBucket.length} from the published deck).`,
    `Sent to Polly: ${outcome.characters} characters, costing $${priceVoicing(outcome.characters).toFixed(4)} at $${POLLY_DOLLARS_PER_MILLION_CHARACTERS} a million.`,
  ];
  if (outcome.voiced.length > 0) {
    lines.push(`Voiced: ${outcome.voiced.join(', ')}.`);
  }
  if (outcome.unvoiced.length > 0) {
    lines.push(`Left muted: ${outcome.unvoiced.join(', ')}.`);
  }
  return lines.join('\n');
}

function removeUnusedClips(deckDir, narratedScenes) {
  const narrationDir = join(deckDir, NARRATION_FOLDER);
  const clipsInUse = new Set(
    narratedScenes.map(({ clip }) => clip.split('/').at(-1)),
  );
  for (const file of readdirSync(narrationDir)) {
    if (!clipsInUse.has(file)) rmSync(join(narrationDir, file));
  }
}

export function synthesizeWithPolly({ spokenText, voice, outputFile }) {
  const requestClips = splitForPolly(spokenText).map((requestText, index) => {
    const requestFile = `${outputFile}.part-${index}`;
    execFileSync(
      'aws',
      [
        'polly',
        'synthesize-speech',
        '--region',
        POLLY_REGION,
        '--engine',
        voice.engine,
        '--voice-id',
        voice.voiceId,
        '--output-format',
        POLLY_OUTPUT_FORMAT,
        '--text',
        requestText,
        requestFile,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    return requestFile;
  });
  writeFileSync(
    outputFile,
    Buffer.concat(requestClips.map((file) => readFileSync(file))),
  );
  requestClips.forEach((file) => rmSync(file));
}

async function fetchClip(url) {
  try {
    const response = await fetch(url);
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export function parseArguments(commandLine) {
  const [pullRequestArgument, target, ...rest] = commandLine;
  const pullRequest = Number(pullRequestArgument);
  if (
    !Number.isInteger(pullRequest) ||
    pullRequest < 1 ||
    !target ||
    rest.length > 0
  ) {
    throw new Error(USAGE);
  }
  const isLocal = target === LOCAL_OPTION;
  return { pullRequest, isLocal, deckUrlBase: isLocal ? null : target };
}

function describeNarrationPaths(pullRequest) {
  const showcaseDir = dirname(manifestPath(pullRequest));
  return {
    storyboard: join(showcaseDir, 'storyboard.json'),
    narration: join(showcaseDir, NARRATION_FILE),
    deckDir: join(showcaseDir, DECK_FOLDER),
  };
}

async function main() {
  const { pullRequest, isLocal, deckUrlBase } = parseArguments(
    process.argv.slice(2),
  );
  const paths = describeNarrationPaths(pullRequest);
  if (!existsSync(paths.storyboard)) {
    throw new Error(
      `there is no ${paths.storyboard}. Run tools/showcase/present.sh ${pullRequest} first.`,
    );
  }
  console.log(`Voicing the narration of PR #${pullRequest}`);
  const outcome = await voiceNarration({
    storyboard: warnOfOrphanedEdits(readNarratedStoryboard(paths)),
    deckDir: paths.deckDir,
    deckUrlBase,
    isSilenceAllowed: isLocal,
  });
  console.log(describeVoicing(outcome));
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`narration-audio: ${error.message}`);
    process.exit(1);
  });
}
