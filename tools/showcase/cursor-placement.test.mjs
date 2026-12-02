import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findRestingPoint, isCursorOver } from './cursor-placement.mjs';

const VIEWPORT = { width: 1280, height: 720 };
const HEADER_PIXELS = 80;

function assertOnScreenBelowHeader(point) {
  assert.ok(point.x >= 0 && point.x + 20 <= VIEWPORT.width, `x ${point.x}`);
  assert.ok(
    point.y >= HEADER_PIXELS && point.y + 30 <= VIEWPORT.height,
    `y ${point.y}`,
  );
}

describe('isCursorOver', () => {
  const box = { x: 300, y: 300, width: 200, height: 100 };

  it('sees the tip inside the box', () => {
    assert.equal(isCursorOver({ x: 400, y: 350 }, box), true);
  });

  it('sees the arrow body over the box when the tip is just above and to its left', () => {
    assert.equal(isCursorOver({ x: 290, y: 280 }, box), true);
  });

  it('passes a cursor clear of the box', () => {
    assert.equal(isCursorOver({ x: 548, y: 448 }, box), false);
    assert.equal(isCursorOver({ x: 270, y: 260 }, box), false);
  });
});

describe('findRestingPoint', () => {
  it('rests below and to the right of a small box, clear of it', () => {
    const box = { x: 300, y: 200, width: 400, height: 100 };

    const point = findRestingPoint(box, VIEWPORT, HEADER_PIXELS);

    assert.deepEqual(point, { x: 748, y: 348 });
    assert.equal(isCursorOver(point, box), false);
  });

  it('rests above a box that reaches the bottom of the screen', () => {
    const box = { x: 300, y: 400, width: 400, height: 300 };

    const point = findRestingPoint(box, VIEWPORT, HEADER_PIXELS);

    assert.equal(point.y, 400 - 48 - 30);
    assert.equal(isCursorOver(point, box), false);
  });

  it('stays on screen and below the header beside a box too tall for above or below', () => {
    const box = { x: 290, y: 90, width: 720, height: 620 };

    const point = findRestingPoint(box, VIEWPORT, HEADER_PIXELS);

    assertOnScreenBelowHeader(point);
    assert.equal(isCursorOver(point, box), false);
  });

  it('stays on screen beside a box that fills the width', () => {
    const box = { x: 0, y: 200, width: 1280, height: 100 };

    assertOnScreenBelowHeader(findRestingPoint(box, VIEWPORT, HEADER_PIXELS));
  });
});
