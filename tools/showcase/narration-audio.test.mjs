import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NARRATION_FOLDER,
  POLLY_DOLLARS_PER_MILLION_CHARACTERS,
  POLLY_VOICE,
  computeClipKey,
  describeClipPath,
  describeVoicing,
  findVoicedClips,
  listNarratedScenes,
  parseArguments,
  priceVoicing,
  splitForPolly,
  voiceNarration,
} from './narration-audio.mjs';

const DECK_URL_BASE = 'https://media.example/pr/301/deck';

function buildStoryboard(narrations) {
  return {
    pullRequest: 301,
    scenes: Object.entries(narrations).map(([id, narration]) => ({
      id,
      narration,
    })),
  };
}

const STORYBOARD = buildStoryboard({
  problem: 'The report cards jumped about while they loaded.',
  change: 'The cards now pack into columns, with a spinner while loading.',
  'see-it': 'Here is the reports page, before and after.',
  silent: '',
});

// Stands in for Polly: writes a fake clip and records what it was asked to say.
function buildPollyStub() {
  const requests = [];
  return {
    requests,
    synthesize: async ({ spokenText, voice, outputFile }) => {
      requests.push({ spokenText, voice });
      writeFileSync(outputFile, `voiced: ${spokenText}`);
    },
  };
}

function refuseBucket() {
  return async () => null;
}

describe('a clip’s key', () => {
  const words = 'The cards now pack into columns.';

  it('stays the same for the same words and voice', () => {
    assert.equal(computeClipKey(words), computeClipKey(words));
    assert.match(
      describeClipPath(words),
      new RegExp(`^${NARRATION_FOLDER}/[0-9a-f]{16}\\.mp3$`),
    );
  });

  it('changes with the words', () => {
    assert.notEqual(
      computeClipKey(words),
      computeClipKey('The cards now pack into rows.'),
    );
  });

  it('changes with the voice and with the engine', () => {
    assert.notEqual(
      computeClipKey(words),
      computeClipKey(words, { ...POLLY_VOICE, voiceId: 'Matthew' }),
    );
    assert.notEqual(
      computeClipKey(words),
      computeClipKey(words, { ...POLLY_VOICE, engine: 'standard' }),
    );
  });

  it('is taken from the words as spoken, so markdown that is not read aloud changes nothing', () => {
    const [plain] = listNarratedScenes(buildStoryboard({ scene: words }));
    const [marked] = listNarratedScenes(
      buildStoryboard({ scene: 'The cards now **pack** into columns.' }),
    );
    assert.equal(plain.clip, marked.clip);
  });

  it('is named by a voice that is a neural one', () => {
    assert.deepEqual(POLLY_VOICE, { voiceId: 'Ruth', engine: 'neural' });
  });
});

describe('voicing a deck', () => {
  let deckDir;

  beforeEach(() => {
    deckDir = mkdtempSync(join(tmpdir(), 'narration-audio-'));
  });

  afterEach(() => {
    rmSync(deckDir, { recursive: true, force: true });
  });

  it('voices each slide that has narration, and skips one with none', async () => {
    const polly = buildPollyStub();
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: polly.synthesize,
    });
    assert.deepEqual(outcome.voiced, ['problem', 'change', 'see-it']);
    assert.equal(polly.requests.length, 3);
    assert.deepEqual(polly.requests[0].voice, POLLY_VOICE);
    assert.deepEqual(Object.keys(findVoicedClips(STORYBOARD, deckDir)), [
      'problem',
      'change',
      'see-it',
    ]);
  });

  it('counts the characters sent and prices them at the neural rate', async () => {
    const polly = buildPollyStub();
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: polly.synthesize,
    });
    const sentCharacters = polly.requests.reduce(
      (sum, request) => sum + request.spokenText.length,
      0,
    );
    assert.equal(outcome.characters, sentCharacters);
    assert.equal(priceVoicing(1_000_000), POLLY_DOLLARS_PER_MILLION_CHARACTERS);
    const report = describeVoicing(outcome);
    assert.match(report, /Voice: Ruth \(neural\)/);
    assert.match(report, /Clips: 3 voiced, 0 reused/);
    assert.match(
      report,
      new RegExp(
        `Sent to Polly: ${sentCharacters} characters, costing \\$0\\.00\\d+ at \\$16 a million`,
      ),
    );
  });

  it('voices nothing again when it is published a second time unchanged', async () => {
    await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: buildPollyStub().synthesize,
    });
    const polly = buildPollyStub();
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: polly.synthesize,
      fetchPublishedClip: refuseBucket(),
    });
    assert.equal(polly.requests.length, 0);
    assert.equal(outcome.characters, 0);
    assert.deepEqual(outcome.reusedHere, ['problem', 'change', 'see-it']);
    assert.match(describeVoicing(outcome), /Clips: 0 voiced, 3 reused/);
  });

  it('voices only the slide whose narration was edited, and drops its old clip', async () => {
    await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: buildPollyStub().synthesize,
    });
    const edited = buildStoryboard({
      problem: 'The report cards jumped about while they loaded.',
      change: 'Now the cards pack neatly, and a spinner shows while they load.',
      'see-it': 'Here is the reports page, before and after.',
    });
    const polly = buildPollyStub();
    const outcome = await voiceNarration({
      storyboard: edited,
      deckDir,
      synthesize: polly.synthesize,
    });
    assert.deepEqual(outcome.voiced, ['change']);
    assert.deepEqual(
      polly.requests.map((request) => request.spokenText),
      [edited.scenes[1].narration],
    );
    assert.equal(readdirSync(join(deckDir, NARRATION_FOLDER)).length, 3);
  });

  it('reuses the published deck’s clips from a fresh checkout, voicing nothing', async () => {
    const polly = buildPollyStub();
    const askedFor = [];
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      deckUrlBase: DECK_URL_BASE,
      synthesize: polly.synthesize,
      fetchPublishedClip: async (url) => {
        askedFor.push(url);
        return Buffer.from('published clip');
      },
    });
    assert.equal(polly.requests.length, 0);
    assert.deepEqual(outcome.reusedFromBucket, ['problem', 'change', 'see-it']);
    assert.ok(
      askedFor.every((url) =>
        url.startsWith(`${DECK_URL_BASE}/${NARRATION_FOLDER}/`),
      ),
    );
    assert.equal(Object.keys(findVoicedClips(STORYBOARD, deckDir)).length, 3);
  });

  it('voices a clip the published deck does not have', async () => {
    const polly = buildPollyStub();
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      deckUrlBase: DECK_URL_BASE,
      synthesize: polly.synthesize,
      fetchPublishedClip: refuseBucket(),
    });
    assert.equal(polly.requests.length, 3);
    assert.equal(outcome.reusedFromBucket.length, 0);
  });

  it('links no clip voiced from older words', async () => {
    await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      synthesize: buildPollyStub().synthesize,
    });
    const edited = buildStoryboard({
      problem: 'Different words now.',
      change: STORYBOARD.scenes[1].narration,
    });
    assert.deepEqual(Object.keys(findVoicedClips(edited, deckDir)), ['change']);
  });

  it('fails a publish when Polly refuses', async () => {
    await assert.rejects(
      voiceNarration({
        storyboard: STORYBOARD,
        deckDir,
        synthesize: async () => {
          throw new Error(
            'the security token included in the request is expired',
          );
        },
      }),
      /token included in the request is expired/,
    );
  });

  it('leaves a local preview muted when Polly refuses, asking only once', async (context) => {
    const warn = context.mock.method(console, 'warn', () => undefined);
    let attempts = 0;
    const outcome = await voiceNarration({
      storyboard: STORYBOARD,
      deckDir,
      isSilenceAllowed: true,
      synthesize: async () => {
        attempts += 1;
        throw new Error('not signed in');
      },
    });
    assert.equal(attempts, 1);
    assert.match(
      warn.mock.calls[0].arguments[0],
      /Polly could not voice problem, so it and the slides after it stay muted: not signed in/,
    );
    assert.deepEqual(outcome.unvoiced, ['problem', 'change', 'see-it']);
    assert.deepEqual(findVoicedClips(STORYBOARD, deckDir), {});
    assert.ok(!existsSync(join(deckDir, NARRATION_FOLDER, 'anything.mp3')));
  });
});

describe('long narration', () => {
  it('is sent to Polly a few sentences at a time, each under its limit', () => {
    const sentence = `Each ${'word '.repeat(150).trim()}.`;
    const requests = splitForPolly(Array(8).fill(sentence).join(' '));
    assert.ok(requests.length > 1);
    assert.ok(requests.every((request) => request.length <= 3000));
    assert.equal(requests.join(' '), Array(8).fill(sentence).join(' '));
  });

  it('is one request when it fits', () => {
    assert.deepEqual(splitForPolly('One. Two.'), ['One. Two.']);
  });
});

describe('the command line', () => {
  it('takes a PR and --local, or a PR and the deck’s address', () => {
    assert.deepEqual(parseArguments(['301', '--local']), {
      pullRequest: 301,
      isLocal: true,
      deckUrlBase: null,
    });
    assert.deepEqual(parseArguments(['301', DECK_URL_BASE]), {
      pullRequest: 301,
      isLocal: false,
      deckUrlBase: DECK_URL_BASE,
    });
    assert.throws(() => parseArguments(['301']), /Usage/);
    assert.throws(() => parseArguments(['pr', '--local']), /Usage/);
  });
});
