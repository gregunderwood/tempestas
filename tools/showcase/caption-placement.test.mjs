import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseCaptionSpot,
  findCaptionsCoveringSubjects,
  findCaptionBandPixels,
  findSideWidth,
  listCaptionSpots,
  overlaps,
} from './caption-placement.mjs';

const VIEWPORT = { width: 1280, height: 720 };
const WIDE_CAPTION = { width: 600, height: 60 };
const SIDE_CAPTION = { width: 312, height: 150 };
// The device dialog: centred, nearly the full height, with its buttons at the bottom.
const DEVICE_DIALOG = { x: 368, y: 56, width: 544, height: 610 };

function findSpot(spots, name) {
  return spots.find((spot) => spot.name === name);
}

describe('overlaps', () => {
  it('sees boxes that share any area', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };

    assert.equal(overlaps(box, { x: 99, y: 99, width: 10, height: 10 }), true);
    assert.equal(overlaps(box, { x: 100, y: 0, width: 10, height: 10 }), false);
  });
});

describe('findCaptionBandPixels', () => {
  it('reaches higher for the larger presenting captions', () => {
    assert.equal(findCaptionBandPixels(22), 126);
    assert.equal(findCaptionBandPixels(30), 148);
  });
});

describe('findSideWidth', () => {
  it('fits a caption to the right of a centred dialog', () => {
    assert.equal(findSideWidth(VIEWPORT, DEVICE_DIALOG), 320);
  });

  it('has no side spot without a dialog, or beside a wide one', () => {
    const wideDialog = { x: 100, y: 56, width: 1000, height: 600 };

    assert.equal(findSideWidth(VIEWPORT, null), null);
    assert.equal(findSideWidth(VIEWPORT, wideDialog), null);
  });
});

describe('listCaptionSpots', () => {
  it('centres the caption at the bottom and the top', () => {
    const spots = listCaptionSpots(VIEWPORT, WIDE_CAPTION, null, null);

    assert.deepEqual(findSpot(spots, 'bottom').box, {
      x: 340,
      y: 624,
      width: 600,
      height: 60,
    });
    assert.deepEqual(findSpot(spots, 'top').box, {
      x: 340,
      y: 36,
      width: 600,
      height: 60,
    });
    assert.equal(spots.length, 2);
  });

  it('adds a spot beside an open dialog, centred on the page', () => {
    const spots = listCaptionSpots(
      VIEWPORT,
      WIDE_CAPTION,
      SIDE_CAPTION,
      DEVICE_DIALOG,
    );

    assert.deepEqual(findSpot(spots, 'beside the dialog').box, {
      x: 936,
      y: 285,
      width: 312,
      height: 150,
    });
  });
});

describe('chooseCaptionSpot', () => {
  const spots = listCaptionSpots(
    VIEWPORT,
    WIDE_CAPTION,
    SIDE_CAPTION,
    DEVICE_DIALOG,
  );

  it('keeps the caption at the bottom when nothing is in the way', () => {
    assert.equal(chooseCaptionSpot(spots, []).name, 'bottom');
  });

  it('moves it to the top when the target is under it', () => {
    const sendButton = { x: 300, y: 650, width: 120, height: 40 };

    assert.equal(chooseCaptionSpot(spots, [sendButton]).name, 'top');
  });

  it('puts it beside a dialog that reaches both edges, clear of its title and buttons', () => {
    assert.equal(
      chooseCaptionSpot(spots, [DEVICE_DIALOG]).name,
      'beside the dialog',
    );
  });

  it('falls back to the bottom when nowhere is clear', () => {
    const everything = { x: 0, y: 0, width: 1280, height: 720 };

    assert.equal(chooseCaptionSpot(spots, [everything]).name, 'bottom');
  });
});

describe('findCaptionsCoveringSubjects', () => {
  const fanRow = { x: 296, y: 600, width: 700, height: 40 };
  const bottomCaption = { x: 200, y: 626, width: 880, height: 58 };
  const topCaption = { x: 200, y: 36, width: 880, height: 58 };

  it('names a caption drawn over the subject it describes', () => {
    const placements = [
      {
        text: 'A fan was added',
        captionBox: bottomCaption,
        subjectBox: fanRow,
      },
    ];

    assert.deepEqual(findCaptionsCoveringSubjects(placements), [
      'caption "A fan was added" covers what it describes',
    ]);
  });

  it('passes a caption clear of its subject, or one with no subject', () => {
    const placements = [
      { text: 'A fan was added', captionBox: topCaption, subjectBox: fanRow },
      {
        text: 'Nothing to point at',
        captionBox: bottomCaption,
        subjectBox: null,
      },
    ];

    assert.deepEqual(findCaptionsCoveringSubjects(placements), []);
  });
});
