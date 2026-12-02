// Where a walkthrough's cursor rests so that it never sits on what a spotlight shows.

// The drawn arrow reaches this far right of and below the point it marks.
export const CURSOR_WIDTH_PIXELS = 20;
export const CURSOR_HEIGHT_PIXELS = 30;
const REST_OFFSET_PIXELS = 48;
const VIEWPORT_EDGE_PIXELS = 24;

function clamp(value, lowest, highest) {
  return Math.min(Math.max(value, lowest), highest);
}

export function isCursorOver(point, box) {
  return (
    point.x + CURSOR_WIDTH_PIXELS >= box.x &&
    point.x <= box.x + box.width &&
    point.y + CURSOR_HEIGHT_PIXELS >= box.y &&
    point.y <= box.y + box.height
  );
}

// Below and to the right of the box, else above it, else beside it, always on screen below the header.
export function findRestingPoint(box, viewport, headerPixels) {
  const lowestY = headerPixels + VIEWPORT_EDGE_PIXELS;
  const highestY =
    viewport.height - VIEWPORT_EDGE_PIXELS - CURSOR_HEIGHT_PIXELS;
  const highestX = viewport.width - VIEWPORT_EDGE_PIXELS - CURSOR_WIDTH_PIXELS;
  const below = box.y + box.height + REST_OFFSET_PIXELS;
  const above = box.y - REST_OFFSET_PIXELS - CURSOR_HEIGHT_PIXELS;
  const beside = box.y + box.height / 2;
  const y = below <= highestY ? below : above >= lowestY ? above : beside;
  return {
    x: clamp(
      box.x + box.width + REST_OFFSET_PIXELS,
      VIEWPORT_EDGE_PIXELS,
      highestX,
    ),
    y: clamp(y, lowestY, highestY),
  };
}
