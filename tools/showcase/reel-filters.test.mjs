import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardArguments,
  buildClipArguments,
  buildFadeFilter,
  buildJoinArguments,
  buildPanExpression,
  buildWipeArguments,
  findPanDistance,
  readPngSize,
  renderConcatList,
  toFrameHeight,
} from './reel-filters.mjs';
import { H264_OPTIONS } from './video-encoding.mjs';

const DESKTOP_SHOT = { width: 1280, height: 1467 };
const SHORT_SHOT = { width: 1280, height: 600 };

function buildPngHeader(width, height) {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function readFilter(ffmpegArguments) {
  return ffmpegArguments[ffmpegArguments.indexOf('-filter_complex') + 1];
}

function evaluatePan(expression, seconds) {
  const javascript = expression
    .replaceAll('t', String(seconds))
    .replace(/clip\(([^,]+),0,1\)/g, 'Math.min(Math.max($1,0),1)');
  return Function(`return ${javascript}`)();
}

describe('screenshot framing', () => {
  it('reads a PNG’s size from its header', () => {
    assert.deepEqual(readPngSize(buildPngHeader(1280, 1467)), DESKTOP_SHOT);
    assert.equal(readPngSize(Buffer.from('not a png at all, really')), null);
  });

  it('scales a shot to the frame’s width, and never below its height', () => {
    assert.equal(toFrameHeight(DESKTOP_SHOT), 2200);
    assert.equal(toFrameHeight(SHORT_SHOT), 1080);
  });

  it('pans slowly, never past the shorter of the pair', () => {
    assert.equal(findPanDistance([DESKTOP_SHOT], 4), 600);
    assert.equal(
      findPanDistance([DESKTOP_SHOT, { width: 1280, height: 800 }], 4),
      120,
    );
    assert.equal(findPanDistance([DESKTOP_SHOT, SHORT_SHOT], 4), 0);
  });

  it('eases a pan from where it starts to where it ends', () => {
    const expression = buildPanExpression({
      fromY: 600,
      toY: 0,
      startSeconds: 1.5,
      seconds: 4,
    });
    assert.equal(evaluatePan(expression, 0), 600);
    assert.equal(evaluatePan(expression, 1.5), 600);
    assert.equal(evaluatePan(expression, 3.5), 300);
    assert.equal(evaluatePan(expression, 9), 0);
  });
});

describe('segment command lines', () => {
  it('fades every segment in and out within its own length', () => {
    assert.equal(
      buildFadeFilter(5.2),
      'fade=t=in:st=0:d=0.4,fade=t=out:st=4.8:d=0.4',
    );
  });

  it('holds a card for its seconds, encoded like the walkthroughs', () => {
    const ffmpegArguments = buildCardArguments({
      image: 'card.png',
      seconds: 5.2,
      output: 'card.mp4',
    });
    assert.deepEqual(ffmpegArguments.slice(3, 11), [
      '-loop',
      '1',
      '-framerate',
      '30',
      '-t',
      '5.2',
      '-i',
      'card.png',
    ]);
    assert.deepEqual(
      ffmpegArguments.slice(-H264_OPTIONS.length - 1, -1),
      H264_OPTIONS,
    );
    assert.equal(ffmpegArguments.at(-1), 'card.mp4');
  });

  it('wipes from before to after once before has panned', () => {
    const ffmpegArguments = buildWipeArguments({
      before: 'before.png',
      after: 'after.png',
      beforeOverlay: 'before-label.png',
      afterOverlay: 'after-label.png',
      panDistance: 600,
      output: 'wipe.mp4',
    });
    const filter = readFilter(ffmpegArguments);
    assert.match(filter, /xfade=transition=wipeleft:duration=1\.5:offset=4,/);
    assert.match(filter, /\[beforeShot\]\[2:v\]overlay=0:0\[before\]/);
    assert.match(filter, /\[afterShot\]\[3:v\]overlay=0:0\[after\]/);
    assert.match(filter, /fade=t=out:st=9\.1:d=0\.4/);
    assert.deepEqual(
      ffmpegArguments.filter(
        (argument, index) => ffmpegArguments[index - 1] === '-t',
      ),
      ['5.5', '5.5'],
    );
  });

  it('passes a clip’s own frames through, time-lapse badges and all, adding only the overlay and fades', () => {
    const ffmpegArguments = buildClipArguments({
      clip: 'node-update.mp4',
      overlay: 'note.png',
      seconds: 36.9,
      output: 'walk-segment.mp4',
    });
    assert.deepEqual(ffmpegArguments.slice(3, 7), [
      '-i',
      'node-update.mp4',
      '-i',
      'note.png',
    ]);
    assert.equal(
      readFilter(ffmpegArguments),
      '[0:v]fps=30,scale=1920:1080,setsar=1[clip];[clip][1:v]overlay=0:0,fade=t=in:st=0:d=0.4,fade=t=out:st=36.5:d=0.4,format=yuv420p[segment]',
    );
  });

  it('plays a walkthrough at its own pace, only fading and overlaying it', () => {
    const filter = readFilter(
      buildClipArguments({
        clip: 'walk.mp4',
        overlay: 'note.png',
        seconds: 89.7,
        output: 'walk-segment.mp4',
      }),
    );
    assert.doesNotMatch(filter, /setpts|trim/);
    assert.match(filter, /\[clip\]\[1:v\]overlay=0:0,fade=t=in/);
  });
});

describe('joining', () => {
  it('lists each segment for the concat demuxer, quoting a stray apostrophe', () => {
    assert.equal(
      renderConcatList(['/reel/01-card.mp4', "/Greg's/02-card.mp4"]),
      "file '/reel/01-card.mp4'\nfile '/Greg'\\''s/02-card.mp4'\n",
    );
  });

  it('joins without encoding again', () => {
    const ffmpegArguments = buildJoinArguments({
      listFile: 'segments.txt',
      output: 'reel.mp4',
    });
    assert.deepEqual(ffmpegArguments.slice(ffmpegArguments.indexOf('-c'), -1), [
      '-c',
      'copy',
      '-movflags',
      '+faststart',
    ]);
  });
});
