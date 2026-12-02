import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listTestStarts, readDurationSeconds } from './join-test-videos.mjs';

const FFMPEG_REPORT = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'segment.mp4':
  Duration: 00:01:02.48, start: 0.000000, bitrate: 312 kb/s
At least one output file must be specified`;

describe('readDurationSeconds', () => {
  it('reads hours, minutes and seconds from the input report', () => {
    assert.equal(readDurationSeconds(FFMPEG_REPORT), 62.48);
  });

  it('fails when ffmpeg reports no duration', () => {
    assert.throws(() => readDurationSeconds('No such file'), /no duration/);
  });
});

describe('listTestStarts', () => {
  it('starts each test where the tests before it end', () => {
    const testVideos = [
      { title: 'asks first', file: 'a.webm' },
      { title: 'updates', file: 'b.webm' },
      { title: 'says why', file: 'c.webm' },
    ];

    assert.deepEqual(listTestStarts(testVideos, [3.2, 17.04, 2]), [
      { title: 'asks first', seconds: 0 },
      { title: 'updates', seconds: 3.2 },
      { title: 'says why', seconds: 20.24 },
    ]);
  });
});
