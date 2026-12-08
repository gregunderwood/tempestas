// Which storyboard scenes a reel shows, in what order, and for how long, so it reads unhurried and still ends inside two minutes.

import {
  countCardWords,
  describeEndCard,
  describeSceneCard,
  describeStaleNote,
  describeTitleCard,
  isCardScene,
  listStaleCommits,
} from './reel-cards.mjs';

export const REEL_SECONDS_AT_MOST = 118;
export const REEL_SECONDS_AT_LEAST = 60;
export const FADE_SECONDS = 0.4;
export const SCREENSHOT_TIMING = {
  beforeSeconds: 4,
  wipeSeconds: 1.5,
  afterSeconds: 4,
};
export const AFTER_ONLY_SECONDS = 6;
// A part's narration starts once its fade-in ends, and the part is held a breath past the clip's end.
export const NARRATION_LEAD_SECONDS = FADE_SECONDS;
export const NARRATION_PAUSE_SECONDS = 1;
export const LEFT_OUT_REASONS = {
  forLength: 'left out to keep the reel under two minutes',
  insideClip: 'shown inside the walkthrough clip',
  noDesktopShot: 'it has no desktop screenshot',
  noShotDownload: 'its screenshot did not download',
  noClip: 'its video did not download',
  noLayout: 'the reel has no layout for it yet',
};

const CARD_SHORTEST_SECONDS = 4.5;
const READING_SETTLE_SECONDS = 1.5;
const READING_WORDS_PER_SECOND = 3.5;
const TENTHS_PER_SECOND = 10;
const FLOATING_POINT_SLACK = 1e-9;
const TITLE_ORDER = -1;
const END_ORDER = Number.MAX_SAFE_INTEGER;

// Lower comes first when room is short, and nothing jumps a scene that was dropped: seeing the change beats reading about the checks.
const OPTIONAL_PRIORITIES = {
  screenshots: 1,
  walkthrough: 1,
  terminal: 1,
  'api-examples': 2,
  'red-green': 2,
  safety: 2,
  verified: 3,
  review: 4,
  next: 5,
};

const REQUIRED_LAYOUTS = new Set(['title', 'statement', 'end']);

const SCENE_CANDIDATE_BUILDERS = {
  screenshots: buildScreenshotsCandidate,
  walkthrough: buildWalkthroughCandidate,
  terminal: buildTerminalCandidate,
  chapter: (storyboard, scene) => ({
    leftOut: LEFT_OUT_REASONS.insideClip,
    walkthroughId: scene.evidence[0]?.id ?? null,
  }),
};

// How long a card's words are fully on screen, between its fades.
export function readingSeconds(wordCount) {
  return roundUpToTenth(
    Math.max(
      CARD_SHORTEST_SECONDS,
      READING_SETTLE_SECONDS + wordCount / READING_WORDS_PER_SECOND,
    ),
  );
}

// The fades come on top of the reading time, so even the shortest card is wholly visible for 4.5 s.
export function cardSeconds(wordCount) {
  return roundUpToTenth(readingSeconds(wordCount) + 2 * FADE_SECONDS);
}

export function screenshotSeconds(hasBefore) {
  if (!hasBefore) return AFTER_ONLY_SECONDS;
  return (
    SCREENSHOT_TIMING.beforeSeconds +
    SCREENSHOT_TIMING.wipeSeconds +
    SCREENSHOT_TIMING.afterSeconds
  );
}

export function narratedPartSeconds(clipSeconds) {
  return roundUpToTenth(
    NARRATION_LEAD_SECONDS + clipSeconds + NARRATION_PAUSE_SECONDS,
  );
}

// downloadedMedia has an entry for each picture or video that downloaded, with a video's length in seconds.
// narrationClips maps a scene id to its voiced clip's file and length in seconds.
export function planReel(storyboard, downloadedMedia, narrationClips = {}) {
  const { candidates, leftOut } = listCandidates(
    storyboard,
    downloadedMedia,
    narrationClips,
  );
  const { chosen, leftOutForLength } = chooseWithinLength(candidates);
  const totalSeconds = sumSeconds(chosen);
  return {
    pullRequest: storyboard.pullRequest,
    head: storyboard.head,
    title: storyboard.title,
    segments: placeInOrder(chosen),
    leftOut: explainChapters([...leftOut, ...leftOutForLength], chosen),
    totalSeconds: roundUpToTenth(totalSeconds),
    isOverLength: totalSeconds > REEL_SECONDS_AT_MOST,
    isShort: totalSeconds < REEL_SECONDS_AT_LEAST,
  };
}

export function listNarrationPlacements(plan) {
  return plan.segments
    .filter((segment) => segment.narration)
    .map((segment) => ({
      file: segment.narration.file,
      startsAt: roundUpToTenth(segment.startsAt + NARRATION_LEAD_SECONDS),
    }));
}

function listCandidates(storyboard, downloadedMedia, narrationClips) {
  const candidates = [
    buildCardCandidate(describeTitleCard(storyboard), {
      id: 'title',
      title: storyboard.title,
      order: TITLE_ORDER,
    }),
  ];
  const leftOut = [];
  let isFirstWalkthrough = true;
  storyboard.scenes.forEach((scene, order) => {
    const outcome = buildSceneCandidate(storyboard, scene, {
      order,
      downloadedMedia,
      isFirstWalkthrough,
    });
    if (outcome.leftOut) {
      leftOut.push({
        id: scene.id,
        reason: outcome.leftOut,
        ...(outcome.walkthroughId
          ? { walkthroughId: outcome.walkthroughId }
          : {}),
      });
      return;
    }
    if (outcome.candidate.segment.kind === 'walkthrough') {
      isFirstWalkthrough = false;
    }
    candidates.push(addNarration(outcome.candidate, narrationClips[scene.id]));
  });
  candidates.push(
    buildCardCandidate(describeEndCard(storyboard), {
      id: 'end',
      title: 'The whole story is on the PR',
      order: END_ORDER,
    }),
  );
  return { candidates, leftOut };
}

function addNarration(candidate, narrationClip) {
  if (!narrationClip) return candidate;
  const narratedSeconds = narratedPartSeconds(narrationClip.seconds);
  return {
    ...candidate,
    seconds: Math.max(candidate.seconds, narratedSeconds),
    ...(candidate.detailedSeconds === undefined
      ? {}
      : {
          detailedSeconds: Math.max(candidate.detailedSeconds, narratedSeconds),
        }),
    segment: {
      ...candidate.segment,
      narration: { file: narrationClip.file, seconds: narrationClip.seconds },
    },
  };
}

function buildSceneCandidate(storyboard, scene, context) {
  if (isCardScene(scene)) {
    const card = describeSceneCard(storyboard, scene);
    return {
      candidate: buildCardCandidate(card, {
        id: scene.id,
        title: card.heading,
        order: context.order,
        staleCommits: listStaleCommits(scene.evidence),
      }),
    };
  }
  const buildCandidate = SCENE_CANDIDATE_BUILDERS[scene.layout];
  if (!buildCandidate) return { leftOut: LEFT_OUT_REASONS.noLayout };
  return buildCandidate(storyboard, scene, context);
}

function buildCardCandidate(card, { id, title, order, staleCommits = [] }) {
  return {
    order,
    isRequired: REQUIRED_LAYOUTS.has(card.layout),
    isStory: card.layout === 'statement',
    priority: OPTIONAL_PRIORITIES[card.layout] ?? 0,
    seconds: cardSeconds(countCardWords(card, false)),
    detailedSeconds: cardSeconds(countCardWords(card, true)),
    isDetailed: false,
    segment: { id, title, kind: 'card', staleCommits, card },
  };
}

// A before shot that did not download leaves the after shot to pan alone.
function buildScreenshotsCandidate(
  storyboard,
  scene,
  { order, downloadedMedia },
) {
  const { desktop, page } = scene.content;
  if (!desktop.after) return { leftOut: LEFT_OUT_REASONS.noDesktopShot };
  if (!downloadedMedia[desktop.after]) {
    return { leftOut: LEFT_OUT_REASONS.noShotDownload };
  }
  const before = downloadedMedia[desktop.before] ? desktop.before : null;
  const staleCommits = listStaleCommits(scene.evidence);
  return {
    candidate: {
      order,
      isRequired: false,
      priority: OPTIONAL_PRIORITIES.screenshots,
      seconds: screenshotSeconds(Boolean(before)),
      segment: {
        id: scene.id,
        title: before ? `${page}, before and after` : page,
        kind: 'screenshots',
        staleCommits,
        screenshots: {
          page,
          before,
          after: desktop.after,
          staleNote: describeStaleNote(storyboard, staleCommits),
        },
      },
    },
  };
}

function buildWalkthroughCandidate(storyboard, scene, context) {
  return buildClipCandidate(storyboard, scene, context, {
    kind: 'walkthrough',
    isRequired: context.isFirstWalkthrough,
  });
}

// A terminal session plays at its recorded pace, like a walkthrough, but the story never needs one to be told.
function buildTerminalCandidate(storyboard, scene, context) {
  return buildClipCandidate(storyboard, scene, context, {
    kind: 'terminal',
    isRequired: false,
  });
}

function buildClipCandidate(
  storyboard,
  scene,
  { order, downloadedMedia },
  { kind, isRequired },
) {
  const video = scene.content.video;
  const clipSeconds = video ? downloadedMedia[video]?.seconds : undefined;
  if (!clipSeconds) return { leftOut: LEFT_OUT_REASONS.noClip };
  const staleCommits = listStaleCommits(scene.evidence);
  return {
    candidate: {
      order,
      isRequired,
      priority: OPTIONAL_PRIORITIES[kind],
      seconds: roundUpToTenth(clipSeconds),
      segment: {
        id: scene.id,
        title: scene.onScreen,
        kind,
        staleCommits,
        clip: {
          video,
          recordedSeconds: clipSeconds,
          staleNote: describeStaleNote(storyboard, staleCommits),
        },
      },
    },
  };
}

// The story is told in full before anything optional takes the room.
function chooseWithinLength(candidates) {
  const chosen = candidates.filter((candidate) => candidate.isRequired);
  let totalSeconds = expandStoryWhileRoom(chosen);
  const leftOutForLength = [];
  const optional = candidates
    .filter((candidate) => !candidate.isRequired)
    .sort(
      (first, second) =>
        first.priority - second.priority || first.order - second.order,
    );
  let firstDroppedPriority = Infinity;
  for (const candidate of optional) {
    const isRoomLeft = totalSeconds + candidate.seconds <= REEL_SECONDS_AT_MOST;
    const isOutranked = candidate.priority > firstDroppedPriority;
    if (!isRoomLeft || isOutranked) {
      firstDroppedPriority = Math.min(firstDroppedPriority, candidate.priority);
      leftOutForLength.push({
        id: candidate.segment.id,
        reason: LEFT_OUT_REASONS.forLength,
      });
      continue;
    }
    chosen.push(candidate);
    totalSeconds += candidate.seconds;
  }
  return { chosen, leftOutForLength };
}

// A story card shows its heading alone when the reel is short of room, and its details when there is room, as it always is when its narration already holds it that long.
function expandStoryWhileRoom(chosen) {
  let totalSeconds = sumSeconds(chosen);
  const storyCards = chosen.filter((candidate) => candidate.isStory);
  for (const candidate of storyCards.sort(byOrder)) {
    const extraSeconds = (candidate.detailedSeconds ?? 0) - candidate.seconds;
    if (totalSeconds + extraSeconds > REEL_SECONDS_AT_MOST) continue;
    candidate.isDetailed = true;
    candidate.seconds = candidate.detailedSeconds;
    totalSeconds += extraSeconds;
  }
  return totalSeconds;
}

// A chapter plays inside its walkthrough only when that walkthrough is in the reel; otherwise it shares the walkthrough's reason.
function explainChapters(leftOut, chosen) {
  const chosenIds = new Set(chosen.map((candidate) => candidate.segment.id));
  const reasonsById = new Map(leftOut.map((item) => [item.id, item.reason]));
  return leftOut.map(({ walkthroughId, ...item }) => {
    if (!walkthroughId || chosenIds.has(walkthroughId)) return item;
    return { ...item, reason: reasonsById.get(walkthroughId) ?? item.reason };
  });
}

function placeInOrder(chosen) {
  let startsAt = 0;
  return [...chosen].sort(byOrder).map((candidate) => {
    const placed = {
      ...candidate.segment,
      seconds: candidate.seconds,
      startsAt: roundUpToTenth(startsAt),
      ...(candidate.segment.kind === 'card'
        ? { isDetailed: candidate.isDetailed }
        : {}),
    };
    startsAt += candidate.seconds;
    return placed;
  });
}

function byOrder(first, second) {
  return first.order - second.order;
}

function sumSeconds(candidates) {
  return candidates.reduce((sum, candidate) => sum + candidate.seconds, 0);
}

function roundUpToTenth(seconds) {
  return (
    Math.ceil(seconds * TENTHS_PER_SECOND - FLOATING_POINT_SLACK) /
    TENTHS_PER_SECOND
  );
}
