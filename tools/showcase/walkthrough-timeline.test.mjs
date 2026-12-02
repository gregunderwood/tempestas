import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChapters,
  buildTimelapseFilter,
  formatVttTimestamp,
  listPosterSeconds,
  renderCaptionsVtt,
  toOutputMilliseconds,
} from './walkthrough-timeline.mjs';

const EIGHTEEN_SECOND_WAIT = {
  fromMilliseconds: 10_000,
  toMilliseconds: 28_000,
  speed: 9,
};

describe('toOutputMilliseconds', () => {
  it('leaves everything before a time-lapse where it was', () => {
    assert.equal(toOutputMilliseconds(9_000, [EIGHTEEN_SECOND_WAIT]), 9_000);
  });

  it('squeezes a moment inside the time-lapse by its speed', () => {
    assert.equal(toOutputMilliseconds(19_000, [EIGHTEEN_SECOND_WAIT]), 11_000);
  });

  it('moves everything after a time-lapse earlier by the time it saved', () => {
    assert.equal(toOutputMilliseconds(30_000, [EIGHTEEN_SECOND_WAIT]), 14_000);
  });

  it('adds up several time-lapses, whatever order they are listed in', () => {
    const later = {
      fromMilliseconds: 40_000,
      toMilliseconds: 50_000,
      speed: 5,
    };

    assert.equal(
      toOutputMilliseconds(60_000, [later, EIGHTEEN_SECOND_WAIT]),
      60_000 - 16_000 - 8_000,
    );
  });
});

describe('buildChapters', () => {
  it('gives each chapter its start in the final video', () => {
    const chapters = [
      { title: 'Choose', description: 'Off while cut off', atMilliseconds: 0 },
      { title: 'Check', description: 'Up to date', atMilliseconds: 30_000 },
    ];

    assert.deepEqual(buildChapters(chapters, [EIGHTEEN_SECOND_WAIT]), [
      { title: 'Choose', description: 'Off while cut off', seconds: 0 },
      { title: 'Check', description: 'Up to date', seconds: 14 },
    ]);
  });
});

describe('formatVttTimestamp', () => {
  it('writes hours, minutes, seconds and milliseconds', () => {
    assert.equal(formatVttTimestamp(3_723_045.4), '01:02:03.045');
  });

  it('never goes below zero', () => {
    assert.equal(formatVttTimestamp(-5), '00:00:00.000');
  });
});

describe('renderCaptionsVtt', () => {
  it('writes one cue per caption, in final-video time', () => {
    const captions = [
      {
        text: 'The fan has no cut-off choice.',
        fromMilliseconds: 2_000,
        toMilliseconds: 6_500,
      },
      { text: 'Up to date.', fromMilliseconds: 29_000, toMilliseconds: 32_000 },
    ];

    assert.equal(
      renderCaptionsVtt(captions, [EIGHTEEN_SECOND_WAIT]),
      [
        'WEBVTT',
        '',
        '1',
        '00:00:02.000 --> 00:00:06.500',
        'The fan has no cut-off choice.',
        '',
        '2',
        '00:00:13.000 --> 00:00:16.000',
        'Up to date.',
        '',
      ].join('\n'),
    );
  });
});

describe('listPosterSeconds', () => {
  it('takes a poster after each chapter card and one at the end', () => {
    const chapters = [{ seconds: 0 }, { seconds: 14 }];

    assert.deepEqual(listPosterSeconds(chapters, 2.6, 40), [2.6, 16.6, 39.9]);
  });
});

describe('buildTimelapseFilter', () => {
  it('plays a walkthrough with no time-lapse straight through', () => {
    assert.equal(
      buildTimelapseFilter([], 12_000, 30),
      '[0:v]split=1[part0];[part0]trim=start=0.000:end=12.000,setpts=PTS-STARTPTS[segment0];[segment0]concat=n=1:v=1:a=0,fps=30[walkthrough]',
    );
  });

  it('speeds up the wait and lays its badge over it', () => {
    const filter = buildTimelapseFilter([EIGHTEEN_SECOND_WAIT], 35_000, 30);

    assert.deepEqual(filter.split(';'), [
      '[0:v]split=3[part0][part1][part2]',
      '[part0]trim=start=0.000:end=10.000,setpts=PTS-STARTPTS[segment0]',
      '[part1]trim=start=10.000:end=28.000,setpts=(PTS-STARTPTS)/9.0000[fast1]',
      '[fast1][1:v]overlay=x=(W-w)/2:y=72[segment1]',
      '[part2]trim=start=28.000:end=35.000,setpts=PTS-STARTPTS[segment2]',
      '[segment0][segment1][segment2]concat=n=3:v=1:a=0,fps=30[walkthrough]',
    ]);
  });
});
