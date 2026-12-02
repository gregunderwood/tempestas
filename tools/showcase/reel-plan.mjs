// Which storyboard scenes a reel shows, in what order, and for how long, so it reads unhurried and still ends inside two minutes.

import {
  countCardWords,
  describeEndCard,
  describeSceneCard,
  describeStaleNote,
  describeTitleCard,
  isCardScene,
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
export const LEFT_OUT_REASONS = {
  forLength: 'left out to keep the reel under two minutes',
  insideClip: 'shown inside the walkthrough clip',
  noDesktopShot: 'it has no desktop screenshot',
  noClip: 'its video did not download',
  noLayout: 'the reel has no layout for it yet',
};

const CARD_SHORTEST_SECONDS = 4.5;
const READING_SETTLE_SECONDS = 1.5;
const READING_WORDS_PER_SECOND = 3;
const TENTHS_PER_SECOND = 10;
const FLOATING_POINT_SLACK = 1e-9;
const TITLE_ORDER = -1;
const END_ORDER = Number.MAX_SAFE_INTEGER;

// Lower comes first when room is short, and nothing jumps a scene that was dropped: seeing the change beats reading about the checks.
const OPTIONAL_PRIORITIES = {
  screenshots: 1,
  walkthrough: 1,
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
  chapter: () => ({ leftOut: LEFT_OUT_REASONS.insideClip }),
};

export function readingSeconds(wordCount) {
  return roundUpToTenth(
    Math.max(
      CARD_SHORTEST_SECONDS,
      READING_SETTLE_SECONDS + wordCount / READING_WORDS_PER_SECOND,
    ),
  );
}

export function screenshotSeconds(hasBefore) {
  if (!hasBefore) return AFTER_ONLY_SECONDS;
  return (
    SCREENSHOT_TIMING.beforeSeconds +
    SCREENSHOT_TIMING.wipeSeconds +
    SCREENSHOT_TIMING.afterSeconds
  );
}

// clipSecondsByUrl holds the length of each walkthrough video that downloaded.
export function planReel(storyboard, clipSecondsByUrl) {
  const { candidates, leftOut } = listCandidates(storyboard, clipSecondsByUrl);
  const { chosen, leftOutForLength } = chooseWithinLength(candidates);
  const totalSeconds = expandDetailsWhileRoom(chosen);
  return {
    pullRequest: storyboard.pullRequest,
    head: storyboard.head,
    title: storyboard.title,
    segments: placeInOrder(chosen),
    leftOut: [...leftOut, ...leftOutForLength],
    totalSeconds: roundUpToTenth(totalSeconds),
    isOverLength: totalSeconds > REEL_SECONDS_AT_MOST,
    isShort: totalSeconds < REEL_SECONDS_AT_LEAST,
  };
}

function listCandidates(storyboard, clipSecondsByUrl) {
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
      clipSecondsByUrl,
      isFirstWalkthrough,
    });
    if (outcome.leftOut) {
      leftOut.push({ id: scene.id, reason: outcome.leftOut });
      return;
    }
    if (outcome.candidate.segment.kind === 'walkthrough') {
      isFirstWalkthrough = false;
    }
    candidates.push(outcome.candidate);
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

function buildSceneCandidate(storyboard, scene, context) {
  if (isCardScene(scene)) {
    const card = describeSceneCard(storyboard, scene);
    return {
      candidate: buildCardCandidate(card, {
        id: scene.id,
        title: card.heading,
        order: context.order,
      }),
    };
  }
  const buildCandidate = SCENE_CANDIDATE_BUILDERS[scene.layout];
  if (!buildCandidate) return { leftOut: LEFT_OUT_REASONS.noLayout };
  return buildCandidate(storyboard, scene, context);
}

function buildCardCandidate(card, { id, title, order }) {
  return {
    order,
    isRequired: REQUIRED_LAYOUTS.has(card.layout),
    priority: OPTIONAL_PRIORITIES[card.layout] ?? 0,
    seconds: readingSeconds(countCardWords(card, false)),
    detailedSeconds: readingSeconds(countCardWords(card, true)),
    isDetailed: false,
    segment: { id, title, kind: 'card', card },
  };
}

function buildScreenshotsCandidate(storyboard, scene, { order }) {
  const { desktop, page } = scene.content;
  if (!desktop.after) return { leftOut: LEFT_OUT_REASONS.noDesktopShot };
  return {
    candidate: {
      order,
      isRequired: false,
      priority: OPTIONAL_PRIORITIES.screenshots,
      seconds: screenshotSeconds(Boolean(desktop.before)),
      segment: {
        id: scene.id,
        title: desktop.before ? `${page}, before and after` : page,
        kind: 'screenshots',
        screenshots: {
          page,
          before: desktop.before,
          after: desktop.after,
          staleNote: describeStaleNote(storyboard, scene.evidence),
        },
      },
    },
  };
}

function buildWalkthroughCandidate(
  storyboard,
  scene,
  { order, clipSecondsByUrl, isFirstWalkthrough },
) {
  const video = scene.content.video;
  const clipSeconds = video ? clipSecondsByUrl[video] : undefined;
  if (!clipSeconds) return { leftOut: LEFT_OUT_REASONS.noClip };
  return {
    candidate: {
      order,
      isRequired: isFirstWalkthrough,
      priority: OPTIONAL_PRIORITIES.walkthrough,
      seconds: roundUpToTenth(clipSeconds),
      segment: {
        id: scene.id,
        title: scene.onScreen,
        kind: 'walkthrough',
        clip: {
          video,
          staleNote: describeStaleNote(storyboard, scene.evidence),
        },
      },
    },
  };
}

function chooseWithinLength(candidates) {
  const chosen = candidates.filter((candidate) => candidate.isRequired);
  let totalSeconds = sumSeconds(chosen);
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

// A story card shows its heading alone when the reel is short of room, and its details when there is room.
function expandDetailsWhileRoom(chosen) {
  let totalSeconds = sumSeconds(chosen);
  for (const candidate of [...chosen].sort(byOrder)) {
    const extraSeconds = (candidate.detailedSeconds ?? 0) - candidate.seconds;
    if (extraSeconds <= 0) continue;
    if (totalSeconds + extraSeconds > REEL_SECONDS_AT_MOST) continue;
    candidate.isDetailed = true;
    candidate.seconds = candidate.detailedSeconds;
    totalSeconds += extraSeconds;
  }
  return totalSeconds;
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
