// Turns screencast frames, which arrive whenever the page repaints, into a steady frame rate by wall-clock time.

const MILLISECONDS_PER_SECOND = 1000;
const JPEG_MARKER_PREFIX = 0xff;
const JPEG_START_OF_IMAGE = 0xd8;
const JPEG_START_OF_SCAN = 0xda;
// SOF0 to SOF15 carry the size, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
const JPEG_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const MARKERS_WITHOUT_LENGTH = new Set([
  0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7,
]);

export function findOutputFrameIndex(
  arrivedAtMilliseconds,
  startedAtMilliseconds,
  framesPerSecond,
) {
  const elapsedSeconds =
    (arrivedAtMilliseconds - startedAtMilliseconds) / MILLISECONDS_PER_SECOND;
  return Math.floor(elapsedSeconds * framesPerSecond);
}

function isJpeg(bytes) {
  return bytes[0] === JPEG_MARKER_PREFIX && bytes[1] === JPEG_START_OF_IMAGE;
}

export function readJpegSize(bytes) {
  if (!isJpeg(bytes)) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== JPEG_MARKER_PREFIX) return null;
    const marker = bytes[offset + 1];
    if (MARKERS_WITHOUT_LENGTH.has(marker)) {
      offset += 2;
      continue;
    }
    if (marker === JPEG_START_OF_SCAN) return null;
    if (JPEG_FRAME_MARKERS.has(marker)) {
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return null;
}

export function isSize(actualSize, wantedSize) {
  return (
    actualSize !== null &&
    actualSize.width === wantedSize.width &&
    actualSize.height === wantedSize.height
  );
}

// keptFrames are { file, outputFrameIndex } in arrival order. Each output frame shows the newest frame
// that had arrived by its time, and frames before the first arrival show the first.
export function listFileForEachOutputFrame(keptFrames) {
  if (keptFrames.length === 0) return [];
  const lastIndex = keptFrames[keptFrames.length - 1].outputFrameIndex;
  const files = [];
  let nextKept = 0;
  let shownFile = keptFrames[0].file;
  for (let outputIndex = 0; outputIndex <= lastIndex; outputIndex++) {
    while (
      nextKept < keptFrames.length &&
      keptFrames[nextKept].outputFrameIndex <= outputIndex
    ) {
      shownFile = keptFrames[nextKept].file;
      nextKept++;
    }
    files.push(shownFile);
  }
  return files;
}
