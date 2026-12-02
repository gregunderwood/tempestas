import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findOutputFrameIndex,
  isSize,
  listFileForEachOutputFrame,
  readJpegSize,
} from './frame-timeline.mjs';

const FRAMES_PER_SECOND = 30;

function buildJpegHeader(width, height) {
  const startOfImage = [0xff, 0xd8];
  const applicationSegment = [0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46];
  const frameSegment = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ];
  return Buffer.from([...startOfImage, ...applicationSegment, ...frameSegment]);
}

describe('findOutputFrameIndex', () => {
  it('counts frames from the start of the recording', () => {
    assert.equal(findOutputFrameIndex(1000, 1000, FRAMES_PER_SECOND), 0);
    assert.equal(findOutputFrameIndex(1033, 1000, FRAMES_PER_SECOND), 0);
    assert.equal(findOutputFrameIndex(1034, 1000, FRAMES_PER_SECOND), 1);
    assert.equal(findOutputFrameIndex(3000, 1000, FRAMES_PER_SECOND), 60);
  });
});

describe('readJpegSize', () => {
  it('reads the width and height from the frame header', () => {
    assert.deepEqual(readJpegSize(buildJpegHeader(1920, 1080)), {
      width: 1920,
      height: 1080,
    });
  });

  it('reads an odd size, such as the window before the viewport applies', () => {
    assert.deepEqual(readJpegSize(buildJpegHeader(1280, 633)), {
      width: 1280,
      height: 633,
    });
  });

  it('gives nothing for bytes that are not a JPEG', () => {
    assert.equal(readJpegSize(Buffer.from('not a jpeg at all')), null);
  });

  it('gives nothing for a JPEG cut off before its frame header', () => {
    assert.equal(
      readJpegSize(buildJpegHeader(1920, 1080).subarray(0, 12)),
      null,
    );
  });
});

describe('isSize', () => {
  it('matches only the exact size', () => {
    const wanted = { width: 1920, height: 1080 };

    assert.equal(isSize({ width: 1920, height: 1080 }, wanted), true);
    assert.equal(isSize({ width: 1280, height: 633 }, wanted), false);
    assert.equal(isSize(null, wanted), false);
  });
});

describe('listFileForEachOutputFrame', () => {
  it('repeats the last frame through a gap', () => {
    const keptFrames = [
      { file: 'a.jpg', outputFrameIndex: 0 },
      { file: 'b.jpg', outputFrameIndex: 1 },
      { file: 'c.jpg', outputFrameIndex: 4 },
    ];

    assert.deepEqual(listFileForEachOutputFrame(keptFrames), [
      'a.jpg',
      'b.jpg',
      'b.jpg',
      'b.jpg',
      'c.jpg',
    ]);
  });

  it('fills the time before the first frame with the first frame', () => {
    const keptFrames = [
      { file: 'a.jpg', outputFrameIndex: 2 },
      { file: 'b.jpg', outputFrameIndex: 3 },
    ];

    assert.deepEqual(listFileForEachOutputFrame(keptFrames), [
      'a.jpg',
      'a.jpg',
      'a.jpg',
      'b.jpg',
    ]);
  });

  it('shows the newest of frames that land on the same output frame', () => {
    const keptFrames = [
      { file: 'a.jpg', outputFrameIndex: 0 },
      { file: 'b.jpg', outputFrameIndex: 0 },
      { file: 'c.jpg', outputFrameIndex: 1 },
    ];

    assert.deepEqual(listFileForEachOutputFrame(keptFrames), [
      'b.jpg',
      'c.jpg',
    ]);
  });

  it('gives nothing when no frame arrived', () => {
    assert.deepEqual(listFileForEachOutputFrame([]), []);
  });
});
