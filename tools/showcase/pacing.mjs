// Every wait in a walkthrough comes from here, so an author never tunes one by hand.

const GLIDE_SHORTEST_MILLISECONDS = 300;
const GLIDE_LONGEST_MILLISECONDS = 1000;
const GLIDE_LONGEST_AT_PIXELS = 1000;
const HOVER_MILLISECONDS = 350;
const CHARACTERS_PER_SECOND = 14;
const TYPING_JITTER = 0.3;
const PASTE_WHEN_TYPING_TAKES_MILLISECONDS = 1800;
const DWELL_SHORTEST_MILLISECONDS = 1200;
const DWELL_MILLISECONDS_PER_WORD = 280;
const DWELL_FIRST_GLANCE_MILLISECONDS = 800;
const EMPHASIS_HOLD_MILLISECONDS = 2500;
const SCROLL_MILLISECONDS = 600;
const CHAPTER_CARD_MILLISECONDS = 2000;
const CHAPTER_CROSSFADE_MILLISECONDS = 600;
const SCENE_BUDGET_MILLISECONDS = 30_000;
const WALKTHROUGH_BUDGET_MILLISECONDS = 180_000;
const TIMELAPSE_MILLISECONDS = 2000;
const TIMELAPSE_WORTH_IT_FROM_MILLISECONDS = 3000;
const MILLISECONDS_PER_SECOND = 1000;

export const TEMPOS = {
  review: { name: 'review', slowdown: 1, captionFontPixels: 22 },
  present: { name: 'present', slowdown: 1.35, captionFontPixels: 30 },
};

export const CURSOR_EASING = 'cubic-bezier(0.45, 0, 0.55, 1)';

export function findTempo(name) {
  const tempo = TEMPOS[name];
  if (!tempo) {
    throw new Error(
      `unknown tempo "${name}": choose ${Object.keys(TEMPOS).join(' or ')}`,
    );
  }
  return tempo;
}

function slowed(milliseconds, tempo) {
  return Math.round(milliseconds * tempo.slowdown);
}

export function glideMilliseconds(distancePixels, tempo) {
  const share = Math.min(
    Math.max(distancePixels, 0) / GLIDE_LONGEST_AT_PIXELS,
    1,
  );
  const glide =
    GLIDE_SHORTEST_MILLISECONDS +
    share * (GLIDE_LONGEST_MILLISECONDS - GLIDE_SHORTEST_MILLISECONDS);
  return slowed(glide, tempo);
}

export function hoverMilliseconds(tempo) {
  return slowed(HOVER_MILLISECONDS, tempo);
}

function isTooLongToType(text) {
  const typingMilliseconds =
    (text.length / CHARACTERS_PER_SECOND) * MILLISECONDS_PER_SECOND;
  return typingMilliseconds > PASTE_WHEN_TYPING_TAKES_MILLISECONDS;
}

// random is a parameter so a test can pin the jitter.
export function planTyping(text, tempo, random = Math.random) {
  if (isTooLongToType(text)) return { method: 'paste', keystrokeDelays: [] };
  const steadyDelay = MILLISECONDS_PER_SECOND / CHARACTERS_PER_SECOND;
  const keystrokeDelays = [...text].map(() => {
    const jitter = (random() - 0.5) * TYPING_JITTER;
    return slowed(steadyDelay * (1 + jitter), tempo);
  });
  return { method: 'type', keystrokeDelays };
}

export function countWords(text) {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

export function dwellMilliseconds(caption, tempo) {
  const reading =
    countWords(caption) * DWELL_MILLISECONDS_PER_WORD +
    DWELL_FIRST_GLANCE_MILLISECONDS;
  return slowed(Math.max(DWELL_SHORTEST_MILLISECONDS, reading), tempo);
}

export function emphasisHoldMilliseconds(tempo) {
  return slowed(EMPHASIS_HOLD_MILLISECONDS, tempo);
}

export function scrollMilliseconds(tempo) {
  return slowed(SCROLL_MILLISECONDS, tempo);
}

export function chapterCardMilliseconds(tempo) {
  return slowed(CHAPTER_CARD_MILLISECONDS, tempo);
}

export function chapterCrossfadeMilliseconds() {
  return CHAPTER_CROSSFADE_MILLISECONDS;
}

export function describeTimelapse(realMilliseconds) {
  const seconds = Math.round(realMilliseconds / MILLISECONDS_PER_SECOND);
  return `⏩ ${seconds} s later`;
}

// A short wait plays at real speed; a long one is squeezed to about two seconds and always labelled.
export function planTimelapse(realMilliseconds) {
  if (realMilliseconds < TIMELAPSE_WORTH_IT_FROM_MILLISECONDS) return null;
  return {
    speed: realMilliseconds / TIMELAPSE_MILLISECONDS,
    outputMilliseconds: TIMELAPSE_MILLISECONDS,
    label: describeTimelapse(realMilliseconds),
  };
}

function formatSeconds(milliseconds) {
  return `${(milliseconds / MILLISECONDS_PER_SECOND).toFixed(1)} s`;
}

function describeLongScene(scene) {
  return `scene "${scene.title}" runs ${formatSeconds(scene.milliseconds)}, over ${formatSeconds(SCENE_BUDGET_MILLISECONDS)}: split it or cut a step`;
}

export function findBudgetOverruns(scenes) {
  const warnings = scenes
    .filter((scene) => scene.milliseconds > SCENE_BUDGET_MILLISECONDS)
    .map(describeLongScene);
  const totalMilliseconds = scenes.reduce(
    (total, scene) => total + scene.milliseconds,
    0,
  );
  if (totalMilliseconds > WALKTHROUGH_BUDGET_MILLISECONDS) {
    warnings.push(
      `the walkthrough runs ${formatSeconds(totalMilliseconds)}, over ${formatSeconds(WALKTHROUGH_BUDGET_MILLISECONDS)}: split it into two`,
    );
  }
  return warnings;
}
