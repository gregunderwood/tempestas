// What a recorded walkthrough becomes once its time-lapses are squeezed: chapters, captions, posters and the ffmpeg filter.

const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const SECONDS_DECIMALS = 2;
const LAST_FRAME_MARGIN_SECONDS = 0.1;
const BADGE_TOP_PIXELS = 72;

function sortByStart(timelapses) {
  return [...timelapses].sort(
    (first, second) => first.fromMilliseconds - second.fromMilliseconds,
  );
}

function squeezedAwayMilliseconds(timelapse) {
  const realMilliseconds =
    timelapse.toMilliseconds - timelapse.fromMilliseconds;
  return realMilliseconds - realMilliseconds / timelapse.speed;
}

// realMilliseconds counts from the start of the recording; the result counts from the start of the final video.
export function toOutputMilliseconds(realMilliseconds, timelapses) {
  let outputMilliseconds = realMilliseconds;
  for (const timelapse of sortByStart(timelapses)) {
    if (realMilliseconds >= timelapse.toMilliseconds) {
      outputMilliseconds -= squeezedAwayMilliseconds(timelapse);
    } else if (realMilliseconds > timelapse.fromMilliseconds) {
      const intoTimelapse = realMilliseconds - timelapse.fromMilliseconds;
      outputMilliseconds -= intoTimelapse - intoTimelapse / timelapse.speed;
    }
  }
  return outputMilliseconds;
}

function toOutputSeconds(realMilliseconds, timelapses) {
  const seconds =
    toOutputMilliseconds(realMilliseconds, timelapses) /
    MILLISECONDS_PER_SECOND;
  return Number(seconds.toFixed(SECONDS_DECIMALS));
}

export function buildChapters(chapters, timelapses) {
  return chapters.map((chapter) => ({
    title: chapter.title,
    description: chapter.description,
    seconds: toOutputSeconds(chapter.atMilliseconds, timelapses),
  }));
}

function padded(value, width) {
  return String(value).padStart(width, '0');
}

export function formatVttTimestamp(milliseconds) {
  const wholeMilliseconds = Math.max(0, Math.round(milliseconds));
  const totalSeconds = Math.floor(wholeMilliseconds / MILLISECONDS_PER_SECOND);
  const hours = Math.floor(
    totalSeconds / (SECONDS_PER_MINUTE * MINUTES_PER_HOUR),
  );
  const minutes =
    Math.floor(totalSeconds / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR;
  const seconds = totalSeconds % SECONDS_PER_MINUTE;
  const remainder = wholeMilliseconds % MILLISECONDS_PER_SECOND;
  return `${padded(hours, 2)}:${padded(minutes, 2)}:${padded(seconds, 2)}.${padded(remainder, 3)}`;
}

export function renderCaptionsVtt(captions, timelapses) {
  const cues = captions.map((caption, index) => {
    const from = toOutputMilliseconds(caption.fromMilliseconds, timelapses);
    const to = toOutputMilliseconds(caption.toMilliseconds, timelapses);
    return `${index + 1}\n${formatVttTimestamp(from)} --> ${formatVttTimestamp(to)}\n${caption.text}`;
  });
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

// A poster just after each chapter's card, when its scene shows, and one of how it ends.
export function listPosterSeconds(chapters, cardSeconds, durationSeconds) {
  const afterEachCard = chapters.map((chapter) =>
    Math.min(chapter.seconds + cardSeconds, durationSeconds),
  );
  const end = Math.max(durationSeconds - LAST_FRAME_MARGIN_SECONDS, 0);
  return [...afterEachCard, end].map((seconds) =>
    Number(seconds.toFixed(SECONDS_DECIMALS)),
  );
}

function toSeconds(milliseconds) {
  return (milliseconds / MILLISECONDS_PER_SECOND).toFixed(3);
}

function listSegments(timelapses, durationMilliseconds) {
  const segments = [];
  let segmentStart = 0;
  sortByStart(timelapses).forEach((timelapse, badgeIndex) => {
    segments.push({ from: segmentStart, to: timelapse.fromMilliseconds });
    segments.push({
      from: timelapse.fromMilliseconds,
      to: timelapse.toMilliseconds,
      speed: timelapse.speed,
      badgeInput: badgeIndex + 1,
    });
    segmentStart = timelapse.toMilliseconds;
  });
  segments.push({ from: segmentStart, to: durationMilliseconds });
  return segments.filter((segment) => segment.to > segment.from);
}

function describeSegment(segment, index) {
  const trim = `[part${index}]trim=start=${toSeconds(segment.from)}:end=${toSeconds(segment.to)}`;
  if (!segment.speed) return `${trim},setpts=PTS-STARTPTS[segment${index}]`;
  const squeezed = `${trim},setpts=(PTS-STARTPTS)/${segment.speed.toFixed(4)}[fast${index}]`;
  const badged = `[fast${index}][${segment.badgeInput}:v]overlay=x=(W-w)/2:y=${BADGE_TOP_PIXELS}[segment${index}]`;
  return `${squeezed};${badged}`;
}

// Input 0 is the real-time video; input n is the badge image for the nth time-lapse.
export function buildTimelapseFilter(
  timelapses,
  durationMilliseconds,
  framesPerSecond,
) {
  const segments = listSegments(timelapses, durationMilliseconds);
  const parts = segments.map((segment, index) => `[part${index}]`).join('');
  const joined = segments.map((segment, index) => `[segment${index}]`).join('');
  return [
    `[0:v]split=${segments.length}${parts}`,
    ...segments.map(describeSegment),
    `${joined}concat=n=${segments.length}:v=1:a=0,fps=${framesPerSecond}[walkthrough]`,
  ].join(';');
}
