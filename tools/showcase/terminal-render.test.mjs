import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LAST_FRAME_HOLD_SECONDS,
  buildFrameList,
  describeRunStyle,
  planFrames,
  renderFrameHtml,
} from './terminal-render.mjs';
import { ANSI_COLOURS } from './terminal-screen.mjs';

function buildSession(events) {
  return { columns: 20, rows: 3, events };
}

function readFrameText(frame) {
  return frame.rows
    .map((runs) =>
      runs
        .map((run) => run.text)
        .join('')
        .trimEnd(),
    )
    .join('|');
}

describe('planning a session’s frames', () => {
  it('draws one frame each time the screen changes, held until the next', () => {
    const frames = planFrames(
      buildSession([
        { seconds: 0, type: 'o', text: '$ x\r\n' },
        { seconds: 1, type: 'o', text: 'a\r\n' },
        { seconds: 2.5, type: 'o', text: 'b' },
      ]),
    );
    assert.deepEqual(
      frames.map((frame) => [
        frame.seconds,
        frame.duration,
        readFrameText(frame),
      ]),
      [
        [0, 1, '$ x||'],
        [1, 1.5, '$ x|a|'],
        [2.5, LAST_FRAME_HOLD_SECONDS, '$ x|a|b'],
      ],
    );
  });

  it('shares a frame between events a few milliseconds apart', () => {
    const frames = planFrames(
      buildSession([
        { seconds: 1.01, type: 'o', text: 'a' },
        { seconds: 1.02, type: 'o', text: 'b' },
      ]),
    );
    assert.equal(frames.length, 1);
    assert.equal(readFrameText(frames[0]), 'ab||');
  });

  it('draws no frame for output that changes nothing on screen', () => {
    const frames = planFrames(
      buildSession([
        { seconds: 0, type: 'o', text: 'a' },
        { seconds: 1, type: 'o', text: '\u001b[?25l' },
      ]),
    );
    assert.equal(frames.length, 1);
    assert.equal(frames[0].duration, LAST_FRAME_HOLD_SECONDS);
  });
});

describe('drawing a frame', () => {
  it('escapes what was printed', () => {
    const html = renderFrameHtml([[{ text: '<b>&', style: {} }]]);
    assert.match(html, /<pre>&lt;b&gt;&amp;<\/pre>/);
  });

  it('swaps the colours of inverse text', () => {
    assert.equal(
      describeRunStyle({ isInverse: true, foreground: null, background: null }),
      `color:${ANSI_COLOURS[0]};background:${ANSI_COLOURS[7]}`,
    );
  });

  it('names the last frame twice, so its hold counts', () => {
    const list = buildFrameList(
      [{ duration: 1 }, { duration: LAST_FRAME_HOLD_SECONDS }],
      (index) => `/frames/${index}.png`,
    );
    assert.equal(
      list,
      [
        "file '/frames/0.png'",
        'duration 1',
        "file '/frames/1.png'",
        `duration ${LAST_FRAME_HOLD_SECONDS}`,
        "file '/frames/1.png'",
        '',
      ].join('\n'),
    );
  });
});
