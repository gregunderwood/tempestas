// Where a walkthrough's caption goes, so it never covers what the viewer is meant to look at.

export const CAPTION_EDGE_MARGIN_PIXELS = 36;
export const CAPTION_WIDEST_PIXELS = 920;
const SIDE_GAP_PIXELS = 24;
const NARROWEST_SIDE_CAPTION_PIXELS = 260;
const CAPTION_LINE_HEIGHT = 1.4;
const CAPTION_LINES_TO_ALLOW = 2;
const CAPTION_VERTICAL_PADDING_PIXELS = 28;

export function overlaps(first, second) {
  return (
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height
  );
}

// How far above the bottom edge a two-line caption reaches, so a scroll can stop short of it.
export function findCaptionBandPixels(fontPixels) {
  return Math.ceil(
    CAPTION_EDGE_MARGIN_PIXELS +
      CAPTION_VERTICAL_PADDING_PIXELS +
      CAPTION_LINES_TO_ALLOW * fontPixels * CAPTION_LINE_HEIGHT,
  );
}

// A caption beside an open dialog, in the space to its right, when there is room for one.
export function findSideWidth(viewport, dialogBox) {
  if (!dialogBox) return null;
  const spaceToTheRight = viewport.width - (dialogBox.x + dialogBox.width);
  const width = spaceToTheRight - 2 * SIDE_GAP_PIXELS;
  return width >= NARROWEST_SIDE_CAPTION_PIXELS ? width : null;
}

function placeCentredSpot(name, viewport, size, y) {
  return {
    name,
    box: { x: (viewport.width - size.width) / 2, y, ...size },
  };
}

export function listCaptionSpots(viewport, wideSize, sideSize, dialogBox) {
  const spots = [
    placeCentredSpot(
      'bottom',
      viewport,
      wideSize,
      viewport.height - CAPTION_EDGE_MARGIN_PIXELS - wideSize.height,
    ),
    placeCentredSpot('top', viewport, wideSize, CAPTION_EDGE_MARGIN_PIXELS),
  ];
  if (sideSize && dialogBox) {
    spots.push({
      name: 'beside the dialog',
      box: {
        x: dialogBox.x + dialogBox.width + SIDE_GAP_PIXELS,
        y: (viewport.height - sideSize.height) / 2,
        ...sideSize,
      },
    });
  }
  return spots;
}

// The first spot clear of everything; if none is, the bottom, where a caption is expected.
export function chooseCaptionSpot(spots, obstacles) {
  const isClear = (spot) =>
    obstacles.every((obstacle) => !overlaps(spot.box, obstacle));
  return spots.find(isClear) ?? spots[0];
}

// A caption shown with its subject on screen must not sit on it; each one that does is named.
export function findCaptionsCoveringSubjects(placements) {
  return placements
    .filter(
      (placement) =>
        placement.subjectBox !== null &&
        overlaps(placement.captionBox, placement.subjectBox),
    )
    .map((placement) => `caption "${placement.text}" covers what it describes`);
}
