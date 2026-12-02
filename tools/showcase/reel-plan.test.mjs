import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import {
  AFTER_ONLY_SECONDS,
  LEFT_OUT_REASONS,
  REEL_SECONDS_AT_MOST,
  planReel,
  readingSeconds,
  screenshotSeconds,
} from './reel-plan.mjs';
import { buildStoryboard } from './storyboard.mjs';
import {
  API_ITEM,
  RED_GREEN_ITEM,
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

function buildFullStoryboard() {
  const inputs = buildInputs();
  const evidence = combineEvidence(
    [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
    readEvidenceFromComments(inputs.comments),
  );
  return buildStoryboard({ ...inputs, evidence });
}

function clipLasting(seconds) {
  return { [WALKTHROUGH_ITEM.files.mp4]: seconds };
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

  it('gives a wordier card a second for every three words, after a moment to find them', () => {
    assert.equal(readingSeconds(30), 11.5);
  });

  it('wipes a pair in nine and a half seconds, and pans a lone after shot for six', () => {
    assert.equal(screenshotSeconds(true), 9.5);
    assert.equal(screenshotSeconds(false), AFTER_ONLY_SECONDS);
  });
});

describe('the reel plan', () => {
  const storyboard = buildFullStoryboard();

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
    const plan = planReel(storyboard, clipLasting(75));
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

  it('notes on a part when its evidence was captured before head', () => {
    const plan = planReel(storyboard, clipLasting(30));
    assert.match(
      findSegment(plan, 'configuration-api').card.footer.staleNote,
      /^Captured at 0ld0000, before head abc1234$/,
    );
    assert.equal(
      findSegment(plan, 'refused-send-proof').card.footer.staleNote,
      null,
    );
  });
});
