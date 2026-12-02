import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPOS,
  chapterCardMilliseconds,
  chapterCrossfadeMilliseconds,
  countWords,
  dwellMilliseconds,
  emphasisHoldMilliseconds,
  findBudgetOverruns,
  findTempo,
  glideMilliseconds,
  hoverMilliseconds,
  planTimelapse,
  planTyping,
  scrollMilliseconds,
} from './pacing.mjs';

const review = TEMPOS.review;
const present = TEMPOS.present;

function alwaysReturn(value) {
  return () => value;
}

describe('findTempo', () => {
  it('finds review and present', () => {
    assert.equal(findTempo('review'), review);
    assert.equal(findTempo('present'), present);
  });

  it('refuses a tempo it does not know, naming the ones it does', () => {
    assert.throws(() => findTempo('fast'), /review or present/);
  });

  it('gives present larger captions than review', () => {
    assert.ok(present.captionFontPixels > review.captionFontPixels);
  });
});

describe('glideMilliseconds', () => {
  it('takes 300 ms for a cursor that barely moves', () => {
    assert.equal(glideMilliseconds(0, review), 300);
  });

  it('grows with the distance', () => {
    assert.equal(glideMilliseconds(500, review), 650);
  });

  it('never takes longer than a second, however far', () => {
    assert.equal(glideMilliseconds(1000, review), 1000);
    assert.equal(glideMilliseconds(4000, review), 1000);
  });

  it('is slower when presenting', () => {
    assert.ok(glideMilliseconds(500, present) > glideMilliseconds(500, review));
  });
});

describe('hoverMilliseconds', () => {
  it('rests about 350 ms on the target before the click', () => {
    assert.equal(hoverMilliseconds(review), 350);
  });
});

describe('planTyping', () => {
  it('types a short value at about 14 characters a second', () => {
    const typing = planTyping('10', review, alwaysReturn(0.5));

    assert.equal(typing.method, 'type');
    assert.deepEqual(typing.keystrokeDelays, [71, 71]);
  });

  it('varies each keystroke a little, both ways', () => {
    const slowest = planTyping('a', review, alwaysReturn(1)).keystrokeDelays[0];
    const fastest = planTyping('a', review, alwaysReturn(0)).keystrokeDelays[0];

    assert.equal(slowest, 82);
    assert.equal(fastest, 61);
  });

  it('types 25 characters, which take 1.8 s', () => {
    assert.equal(planTyping('a'.repeat(25), review).method, 'type');
  });

  it('pastes anything that would take longer than 1.8 s to type', () => {
    const typing = planTyping('a'.repeat(26), review);

    assert.equal(typing.method, 'paste');
    assert.deepEqual(typing.keystrokeDelays, []);
  });
});

describe('countWords', () => {
  it('counts words separated by any white space', () => {
    assert.equal(countWords('  Send it\nto the   node '), 5);
  });

  it('counts nothing in an empty caption', () => {
    assert.equal(countWords(''), 0);
  });
});

describe('dwellMilliseconds', () => {
  it('holds a short caption at least 1.2 s', () => {
    assert.equal(dwellMilliseconds('Saved', review), 1200);
  });

  it('gives 280 ms a word plus 800 ms to look', () => {
    assert.equal(
      dwellMilliseconds('The fan has no cut-off choice yet', review),
      7 * 280 + 800,
    );
  });

  it('holds longer when presenting', () => {
    assert.equal(dwellMilliseconds('Saved', present), 1620);
  });
});

describe('the fixed holds', () => {
  it('holds an emphasis 2.5 s', () => {
    assert.equal(emphasisHoldMilliseconds(review), 2500);
  });

  it('scrolls over about 600 ms', () => {
    assert.equal(scrollMilliseconds(review), 600);
  });

  it('shows a chapter card for 2 s with a 600 ms crossfade', () => {
    assert.equal(chapterCardMilliseconds(review), 2000);
    assert.equal(chapterCrossfadeMilliseconds(), 600);
  });
});

describe('planTimelapse', () => {
  it('plays a short wait at real speed', () => {
    assert.equal(planTimelapse(2900), null);
  });

  it('squeezes a long wait into 2 s, labelled with the real seconds', () => {
    assert.deepEqual(planTimelapse(18_400), {
      speed: 9.2,
      outputMilliseconds: 2000,
      label: '⏩ 18 s later',
    });
  });
});

describe('findBudgetOverruns', () => {
  it('says nothing about scenes within budget', () => {
    const scenes = [
      { title: 'Choose', milliseconds: 29_000 },
      { title: 'Send', milliseconds: 30_000 },
    ];

    assert.deepEqual(findBudgetOverruns(scenes), []);
  });

  it('warns about a scene over 30 s', () => {
    const warnings = findBudgetOverruns([
      { title: 'Send', milliseconds: 31_500 },
    ]);

    assert.deepEqual(warnings, [
      'scene "Send" runs 31.5 s, over 30.0 s: split it or cut a step',
    ]);
  });

  it('warns about a walkthrough over 3 minutes', () => {
    const scenes = [...Array(7).keys()].map((index) => ({
      title: `Scene ${index}`,
      milliseconds: 26_000,
    }));

    assert.deepEqual(findBudgetOverruns(scenes), [
      'the walkthrough runs 182.0 s, over 180.0 s: split it into two',
    ]);
  });
});
