import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import {
  AFTER_ONLY_SECONDS,
  LEFT_OUT_REASONS,
  FADE_SECONDS,
  REEL_SECONDS_AT_MOST,
  cardSeconds,
  planReel,
  readingSeconds,
  screenshotSeconds,
} from './reel-plan.mjs';
import { buildStoryboard } from './storyboard.mjs';
import {
  API_ITEM,
  HEAD,
  RED_GREEN_ITEM,
  TERMINAL_ITEM,
  TERMINAL_SESSION,
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

function buildFullStoryboard() {
  const inputs = buildInputs();
  const evidence = combineEvidence(
    [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
    readEvidenceFromComments(inputs.comments),
    HEAD,
  );
  return buildStoryboard({ ...inputs, evidence });
}

const STORYBOARD = buildFullStoryboard();
const SCREENSHOTS_ID = 'pr-screenshots-nodes-sim-pi';

function findScene(id) {
  return STORYBOARD.scenes.find((scene) => scene.id === id);
}

function listMediaUrls() {
  const { desktop } = findScene(SCREENSHOTS_ID).content;
  return [desktop.before, desktop.after, WALKTHROUGH_ITEM.files.mp4];
}

// Everything downloaded, with the walkthrough this long, apart from the urls named as missing.
function clipLasting(seconds, missingUrls = []) {
  return Object.fromEntries(
    listMediaUrls()
      .filter((url) => !missingUrls.includes(url))
      .map((url) => [
        url,
        { seconds: url === WALKTHROUGH_ITEM.files.mp4 ? seconds : null },
      ]),
  );
}

function withScenes(scenes) {
  return { ...STORYBOARD, scenes };
}

function buildNextCard(id) {
  return { ...findScene('next'), id };
}

function findSegment(plan, id) {
  return plan.segments.find((segment) => segment.id === id);
}

function listIds(items) {
  return items.map((item) => item.id);
}

describe('reading time', () => {
  it('holds even a one-word card for four and a half seconds', () => {
    assert.equal(readingSeconds(1), 4.5);
  });

  it('gives a wordier card a second for every three and a half words, after a moment to find them', () => {
    assert.equal(readingSeconds(35), 11.5);
  });

  it('adds the fades on top, so the shortest card is wholly visible for four and a half seconds', () => {
    assert.equal(cardSeconds(1), 4.5 + 2 * FADE_SECONDS);
  });

  it('wipes a pair in nine and a half seconds, and pans a lone after shot for six', () => {
    assert.equal(screenshotSeconds(true), 9.5);
    assert.equal(screenshotSeconds(false), AFTER_ONLY_SECONDS);
  });
});

describe('the reel plan', () => {
  const storyboard = STORYBOARD;

  it('opens on the title, tells the story, and ends on the end card', () => {
    const plan = planReel(storyboard, clipLasting(30));
    const ids = listIds(plan.segments);
    assert.deepEqual(ids.slice(0, 3), ['title', 'problem', 'change']);
    assert.equal(ids.at(-1), 'end');
  });

  it('keeps the storyboard’s order, with the walkthrough between the screenshots and the API', () => {
    const plan = planReel(storyboard, clipLasting(30));
    const ids = listIds(plan.segments);
    assert.ok(
      ids.indexOf('pr-screenshots-nodes-sim-pi') <
        ids.indexOf('node-configuration'),
    );
    assert.ok(
      ids.indexOf('node-configuration') < ids.indexOf('configuration-api'),
    );
  });

  it('starts each segment where the one before it ends', () => {
    const plan = planReel(storyboard, clipLasting(30));
    plan.segments.slice(1).forEach((segment, index) => {
      const previous = plan.segments[index];
      assert.ok(
        Math.abs(segment.startsAt - (previous.startsAt + previous.seconds)) <
          0.11,
        segment.id,
      );
    });
  });

  it('leaves the chapter scenes out, since the clip already shows them', () => {
    const plan = planReel(storyboard, clipLasting(30));
    const chapters = plan.leftOut.filter((item) =>
      item.id.startsWith('node-configuration-chapter'),
    );
    assert.equal(chapters.length, 2);
    assert.ok(
      chapters.every((item) => item.reason === LEFT_OUT_REASONS.insideClip),
    );
  });

  it('stays under two minutes by dropping the least telling scenes first', () => {
    const plan = planReel(storyboard, clipLasting(60));
    assert.ok(plan.totalSeconds <= REEL_SECONDS_AT_MOST);
    assert.equal(plan.isOverLength, false);
    const droppedForLength = plan.leftOut
      .filter((item) => item.reason === LEFT_OUT_REASONS.forLength)
      .map((item) => item.id);
    assert.ok(droppedForLength.includes('next'));
    assert.ok(findSegment(plan, 'pr-screenshots-nodes-sim-pi'));
  });

  it('keeps a long walkthrough whole, and says the reel runs over', () => {
    const plan = planReel(storyboard, clipLasting(130));
    assert.equal(findSegment(plan, 'node-configuration').seconds, 130);
    assert.equal(plan.isOverLength, true);
  });

  it('tells the story in full before an optional scene takes the room', () => {
    const plan = planReel(storyboard, clipLasting(80));
    assert.equal(findSegment(plan, 'change').isDetailed, true);
    assert.equal(findSegment(plan, SCREENSHOTS_ID), undefined);
  });

  it('keeps out a short, low-priority card once a higher-priority scene was dropped', () => {
    const scenes = [
      findScene('problem'),
      findScene(SCREENSHOTS_ID),
      findScene('node-configuration'),
      buildNextCard('next'),
    ];
    const plan = planReel(withScenes(scenes), clipLasting(90));
    const nextSeconds = findSegment(
      planReel(withScenes([buildNextCard('next')]), {}),
      'next',
    ).seconds;
    assert.ok(plan.totalSeconds + nextSeconds <= REEL_SECONDS_AT_MOST);
    assert.equal(findSegment(plan, SCREENSHOTS_ID), undefined);
    assert.equal(findSegment(plan, 'next'), undefined);
    assert.deepEqual(
      plan.leftOut.filter((item) => item.reason === LEFT_OUT_REASONS.forLength),
      [
        { id: SCREENSHOTS_ID, reason: LEFT_OUT_REASONS.forLength },
        { id: 'next', reason: LEFT_OUT_REASONS.forLength },
      ],
    );
  });

  it('plays a walkthrough with time-lapses for its whole recorded length', () => {
    const plan = planReel(storyboard, clipLasting(36.85));
    const clip = findSegment(plan, 'node-configuration');
    assert.equal(clip.kind, 'walkthrough');
    assert.equal(clip.seconds, 36.9);
    assert.equal(clip.clip.video, WALKTHROUGH_ITEM.files.mp4);
  });

  it('leaves out a screenshot whose after shot did not download', () => {
    const { after } = findScene(SCREENSHOTS_ID).content.desktop;
    const plan = planReel(storyboard, clipLasting(30, [after]));
    assert.equal(findSegment(plan, SCREENSHOTS_ID), undefined);
    assert.deepEqual(
      plan.leftOut.find((item) => item.id === SCREENSHOTS_ID),
      {
        id: SCREENSHOTS_ID,
        reason: LEFT_OUT_REASONS.noShotDownload,
      },
    );
  });

  it('pans the after shot alone when the before shot did not download', () => {
    const { before } = findScene(SCREENSHOTS_ID).content.desktop;
    const plan = planReel(storyboard, clipLasting(30, [before]));
    const screenshots = findSegment(plan, SCREENSHOTS_ID);
    assert.equal(screenshots.screenshots.before, null);
    assert.equal(screenshots.seconds, AFTER_ONLY_SECONDS);
  });

  it('shows a story card’s details only when there is room for them', () => {
    const roomy = planReel(storyboard, clipLasting(20));
    const tight = planReel(storyboard, clipLasting(96));
    assert.equal(findSegment(roomy, 'change').isDetailed, true);
    assert.equal(findSegment(tight, 'change').isDetailed, false);
    assert.ok(
      findSegment(tight, 'change').seconds <
        findSegment(roomy, 'change').seconds,
    );
  });

  it('gives a dropped walkthrough’s chapters the walkthrough’s own reason', () => {
    const plan = planReel(storyboard, clipLasting(130));
    const shown = planReel(storyboard, clipLasting(30));
    const reasonOf = (reel, id) =>
      reel.leftOut.find((item) => item.id === id)?.reason;
    assert.equal(
      reasonOf(shown, 'node-configuration-chapter-1'),
      LEFT_OUT_REASONS.insideClip,
    );
    const missing = planReel(storyboard, {});
    assert.equal(
      reasonOf(missing, 'node-configuration-chapter-1'),
      LEFT_OUT_REASONS.noClip,
    );
    assert.ok(!plan.leftOut.some((item) => 'walkthroughId' in item));
  });

  it('leaves out a walkthrough whose video did not download', () => {
    const plan = planReel(storyboard, {});
    assert.equal(findSegment(plan, 'node-configuration'), undefined);
    assert.deepEqual(
      plan.leftOut.find((item) => item.id === 'node-configuration'),
      { id: 'node-configuration', reason: LEFT_OUT_REASONS.noClip },
    );
  });

  it('wipes the desktop screenshots from before to after', () => {
    const plan = planReel(storyboard, clipLasting(30));
    const screenshots = findSegment(plan, 'pr-screenshots-nodes-sim-pi');
    assert.equal(screenshots.kind, 'screenshots');
    assert.match(screenshots.screenshots.before, /desktop-before\.png$/);
    assert.match(screenshots.screenshots.after, /desktop-after\.png$/);
    assert.equal(screenshots.seconds, screenshotSeconds(true));
  });

  it('notes on a part when its evidence was captured at another commit than head', () => {
    const plan = planReel(storyboard, clipLasting(30));
    assert.match(
      findSegment(plan, 'configuration-api').card.footer.staleNote,
      /^Captured at 0ld0000, not at head abc1234$/,
    );
    assert.equal(
      findSegment(plan, 'refused-send-proof').card.footer.staleNote,
      null,
    );
  });
});

describe('a terminal session in the reel', () => {
  const storyboard = buildStoryboard(
    buildInputs({
      evidence: [TERMINAL_ITEM],
      evidenceData: { [TERMINAL_ITEM.files.data]: TERMINAL_SESSION },
    }),
  );

  it('plays as a clip at its recorded pace', () => {
    const plan = planReel(storyboard, {
      [TERMINAL_ITEM.files.mp4]: { seconds: 4.5 },
    });
    const segment = findSegment(plan, 'agent-update');
    assert.equal(segment.kind, 'terminal');
    assert.equal(segment.seconds, 4.5);
    assert.equal(segment.clip.video, TERMINAL_ITEM.files.mp4);
  });

  it('is left out, with why, when its video did not download', () => {
    const plan = planReel(storyboard, {});
    assert.deepEqual(
      plan.leftOut.find((item) => item.id === 'agent-update'),
      { id: 'agent-update', reason: LEFT_OUT_REASONS.noClip },
    );
  });
});
