import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import {
  NARRATION_LEAD_SECONDS,
  NARRATION_PAUSE_SECONDS,
  REEL_SECONDS_AT_MOST,
  listNarrationPlacements,
  narratedPartSeconds,
  planReel,
  screenshotSeconds,
} from './reel-plan.mjs';
import {
  buildClipArguments,
  buildSoundtrackArguments,
  buildWipeArguments,
} from './reel-filters.mjs';
import { describeNarration } from './reel.mjs';
import { buildStoryboard } from './storyboard.mjs';
import {
  API_ITEM,
  HEAD,
  RED_GREEN_ITEM,
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

const SCREENSHOTS_ID = 'pr-screenshots-nodes-sim-pi';
const WALKTHROUGH_ID = 'node-configuration';
const WALKTHROUGH_SECONDS = 20;

function buildFullStoryboard() {
  const inputs = buildInputs();
  return buildStoryboard({
    ...inputs,
    evidence: combineEvidence(
      [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
      readEvidenceFromComments(inputs.comments),
      HEAD,
    ),
  });
}

const STORYBOARD = buildFullStoryboard();

function downloadEverything() {
  const { desktop } = STORYBOARD.scenes.find(
    (scene) => scene.id === SCREENSHOTS_ID,
  ).content;
  return {
    [desktop.before]: { seconds: null },
    [desktop.after]: { seconds: null },
    [WALKTHROUGH_ITEM.files.mp4]: { seconds: WALKTHROUGH_SECONDS },
  };
}

function clipFor(sceneId, seconds) {
  return { [sceneId]: { file: `/deck/narration/${sceneId}.mp3`, seconds } };
}

function findSegment(plan, id) {
  return plan.segments.find((segment) => segment.id === id);
}

describe('a narrated part’s length', () => {
  it('is its clip, after the fade-in, plus a pause', () => {
    assert.equal(
      narratedPartSeconds(10),
      NARRATION_LEAD_SECONDS + 10 + NARRATION_PAUSE_SECONDS,
    );
  });

  it('holds a card as long as its clip when the clip outlasts the reading time', () => {
    const silent = planReel(STORYBOARD, downloadEverything());
    const narrated = planReel(
      STORYBOARD,
      downloadEverything(),
      clipFor('problem', 15),
    );
    assert.ok(findSegment(silent, 'problem').seconds < narratedPartSeconds(15));
    assert.equal(
      findSegment(narrated, 'problem').seconds,
      narratedPartSeconds(15),
    );
  });

  it('keeps a card’s reading time when its clip is shorter', () => {
    const silent = planReel(STORYBOARD, downloadEverything());
    const narrated = planReel(
      STORYBOARD,
      downloadEverything(),
      clipFor('problem', 0.5),
    );
    assert.equal(
      findSegment(narrated, 'problem').seconds,
      findSegment(silent, 'problem').seconds,
    );
  });

  it('holds a screenshot pair and a walkthrough until their clips end', () => {
    const plan = planReel(STORYBOARD, downloadEverything(), {
      ...clipFor(SCREENSHOTS_ID, 14),
      ...clipFor(WALKTHROUGH_ID, 25),
    });
    assert.equal(
      findSegment(plan, SCREENSHOTS_ID).seconds,
      narratedPartSeconds(14),
    );
    assert.ok(narratedPartSeconds(14) > screenshotSeconds(true));
    const walkthrough = findSegment(plan, WALKTHROUGH_ID);
    assert.equal(walkthrough.seconds, narratedPartSeconds(25));
    assert.equal(walkthrough.clip.recordedSeconds, WALKTHROUGH_SECONDS);
  });

  it('counts the longer parts against the two-minute budget, dropping optional ones', () => {
    const silent = planReel(STORYBOARD, downloadEverything());
    const narrated = planReel(STORYBOARD, downloadEverything(), {
      ...clipFor('problem', 30),
      ...clipFor('change', 30),
      ...clipFor(WALKTHROUGH_ID, 30),
    });
    assert.ok(narrated.totalSeconds <= REEL_SECONDS_AT_MOST);
    assert.ok(narrated.segments.length < silent.segments.length);
    assert.ok(
      narrated.leftOut.some((item) => item.reason.includes('two minutes')),
    );
  });
});

describe('where each clip is laid', () => {
  it('starts each clip at its part’s start, after the fade-in', () => {
    const plan = planReel(STORYBOARD, downloadEverything(), {
      ...clipFor('problem', 6),
      ...clipFor(WALKTHROUGH_ID, 8),
    });
    const placements = listNarrationPlacements(plan);
    assert.deepEqual(
      placements.map((placement) => placement.file),
      ['/deck/narration/problem.mp3', `/deck/narration/${WALKTHROUGH_ID}.mp3`],
    );
    for (const placement of placements) {
      const segment = plan.segments.find(
        (part) => part.narration?.file === placement.file,
      );
      assert.ok(
        Math.abs(
          placement.startsAt - (segment.startsAt + NARRATION_LEAD_SECONDS),
        ) < 0.11,
      );
    }
  });

  it('ends each clip before the next part starts', () => {
    const plan = planReel(STORYBOARD, downloadEverything(), {
      ...clipFor('problem', 12),
      ...clipFor('change', 9),
    });
    const problem = findSegment(plan, 'problem');
    const change = findSegment(plan, 'change');
    assert.ok(
      problem.startsAt + NARRATION_LEAD_SECONDS + 12 <= change.startsAt,
    );
  });

  it('says in the comment how many parts are narrated, and by which voice', () => {
    const plan = planReel(
      STORYBOARD,
      downloadEverything(),
      clipFor('problem', 6),
    );
    assert.match(
      describeNarration(plan),
      /1 of its \d+ parts are narrated by Amazon Polly's Ruth voice/,
    );
    assert.equal(
      describeNarration(planReel(STORYBOARD, downloadEverything())),
      '',
    );
  });
});

describe('the soundtrack’s ffmpeg command', () => {
  const ffmpegArguments = buildSoundtrackArguments({
    video: 'silent.mp4',
    placements: [
      { file: 'one.mp3', startsAt: 0.4 },
      { file: 'two.mp3', startsAt: 12.5 },
    ],
    output: 'reel.mp4',
  });
  const filter =
    ffmpegArguments[ffmpegArguments.indexOf('-filter_complex') + 1];

  it('takes the silent reel first, then each clip', () => {
    assert.deepEqual(
      ffmpegArguments.filter(
        (part, index) => ffmpegArguments[index - 1] === '-i',
      ),
      ['silent.mp4', 'one.mp3', 'two.mp3'],
    );
  });

  it('delays each clip to its part’s start, in milliseconds', () => {
    assert.match(filter, /\[1:a\]adelay=delays=400:all=1\[voice0\]/);
    assert.match(filter, /\[2:a\]adelay=delays=12500:all=1\[voice1\]/);
    assert.match(filter, /amix=inputs=2:normalize=0/);
  });

  it('copies the video as it is and ends with it', () => {
    assert.ok(
      ffmpegArguments
        .join(' ')
        .includes('-map 0:v -map [soundtrack] -c:v copy'),
    );
    assert.ok(ffmpegArguments.includes('-shortest'));
    assert.equal(ffmpegArguments.at(-1), 'reel.mp4');
  });
});

describe('a part held for its narration', () => {
  it('holds a walkthrough’s last frame past its recorded end', () => {
    const ffmpegArguments = buildClipArguments({
      clip: 'walk.mp4',
      overlay: 'overlay.png',
      seconds: 25,
      recordedSeconds: 20,
      output: 'out.mp4',
    });
    assert.match(
      ffmpegArguments.join(' '),
      /tpad=stop_mode=clone:stop_duration=5\[clip\]/,
    );
  });

  it('adds no hold to a walkthrough that outlasts its clip', () => {
    const ffmpegArguments = buildClipArguments({
      clip: 'walk.mp4',
      overlay: 'overlay.png',
      seconds: 20,
      recordedSeconds: 20,
      output: 'out.mp4',
    });
    assert.doesNotMatch(ffmpegArguments.join(' '), /tpad/);
  });

  it('holds a screenshot pair’s after shot longer', () => {
    const ffmpegArguments = buildWipeArguments({
      before: 'before.png',
      after: 'after.png',
      beforeOverlay: 'before-overlay.png',
      afterOverlay: 'after-overlay.png',
      panDistance: 100,
      afterSeconds: 9,
      output: 'out.mp4',
    });
    const loopedLengths = ffmpegArguments.filter(
      (part, index) => ffmpegArguments[index - 1] === '-t',
    );
    assert.deepEqual(loopedLengths, ['5.5', '10.5']);
  });
});
