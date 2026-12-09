import { API_EXAMPLES_KIND, API_EXAMPLES_MARKER } from './api-examples.mjs';
import { RED_GREEN_KIND, RED_GREEN_MARKER } from './red-green-proof.mjs';
import {
  SCENARIOS_MARKER,
  SCENARIO_COMPARISON_KIND,
} from './scenario-comparison.mjs';
import { isCapturedAt } from './storyboard.mjs';
import {
  TERMINAL_KIND,
  TERMINAL_MARKER_PREFIX,
  describeMediaFiles,
  describeTerminalMarker,
} from './terminal-session.mjs';

export const SCREENSHOTS_MARKER = '<!-- pr-screenshots -->';
export const SCREENSHOTS_KIND = 'screenshots';
export const SCREENSHOTS_ITEM_ID = 'pr-screenshots';
export const WALKTHROUGH_MARKER = '<!-- showcase-walkthrough -->';
export const WALKTHROUGH_KIND = 'walkthrough';

const AFTER_COMMIT = /after is this PR, `([0-9a-f]{7,40})`/;
const TAKEN_AT_COMMIT = /Taken at `([0-9a-f]{7,40})`/;
const HEAD_COMMIT = /this PR's head, `([0-9a-f]{7,40})`/;
const RECORDED_AT_COMMIT = /Recorded at `([0-9a-f]{7,40})`/;
const IMAGE_SOURCE = /<img src="([^"]+)"/g;
const IMAGE_SOURCE_ONCE = /<img src="([^"]+)"/;
const PAGE_HEADING = /^### `\/([^`]*)`(?:, before at `\/([^`]*)`)?\s*$/gm;
const WALKTHROUGH_HEADING = /^### (?!`)(.+)$/gm;
const WALKTHROUGH_SCRIPT = /^`([^`]+\/([^/`]+)\.walk\.ts)`/m;
const CHAPTER_LINE = /^\d+\. (\d+:\d{2}) (.+)$/gm;
const PLAYER_LINK = /\[Watch in the player\]\((https:[^)\s]+)\)/;
const MP4_LINK = /\[Download the mp4\]\((https:[^)\s]+)\)/;
const ITEM_HEADING = /^### `([a-z0-9-]+)`\s*$/gm;
const API_DATA_LINK = /\[api\.json\]\((https:[^)\s]+)\)/;
const RED_GREEN_DATA_LINK = /\[red-green\.json\]\((https:[^)\s]+)\)/;
const SCENARIOS_DATA_LINK = /\[scenarios\.json\]\((https:[^)\s]+)\)/;
const PNG_EXTENSION = /\.png$/;
const TERMINAL_MARKER = /^<!-- showcase-terminal:([a-z0-9-]+) -->/;
const TERMINAL_DATA_LINK = /\[terminal\.json\]\((https:[^)\s]+)\)/;
const CONSOLE_COMMAND = /^`{3,}console\n\$ (.+)$/m;
const SECONDS_PER_MINUTE = 60;

const READERS = [
  {
    marker: SCREENSHOTS_MARKER,
    read: readScreenshotsComment,
  },
  {
    marker: WALKTHROUGH_MARKER,
    read: readWalkthroughComment,
  },
  {
    marker: API_EXAMPLES_MARKER,
    read: (body) =>
      readDataComment(body, {
        kind: API_EXAMPLES_KIND,
        marker: API_EXAMPLES_MARKER,
        commitPattern: AFTER_COMMIT,
        dataLink: API_DATA_LINK,
      }),
  },
  {
    marker: RED_GREEN_MARKER,
    read: (body) =>
      readDataComment(body, {
        kind: RED_GREEN_KIND,
        marker: RED_GREEN_MARKER,
        commitPattern: HEAD_COMMIT,
        dataLink: RED_GREEN_DATA_LINK,
      }),
  },
  {
    marker: SCENARIOS_MARKER,
    read: (body) =>
      readDataComment(body, {
        kind: SCENARIO_COMPARISON_KIND,
        marker: SCENARIOS_MARKER,
        commitPattern: HEAD_COMMIT,
        dataLink: SCENARIOS_DATA_LINK,
      }),
  },
];

// The manifest lives only in the checkout that captured, so another checkout reads the same items back from the PR.
export function readEvidenceFromComments(comments) {
  const singleCommentItems = READERS.flatMap(({ marker, read }) => {
    const comment = comments.find((candidate) =>
      (candidate.body ?? '').startsWith(marker),
    );
    return comment ? read(comment.body) : [];
  });
  return [...singleCommentItems, ...readTerminalComments(comments)];
}

// Each terminal item has a comment of its own, marked with its plan id.
function readTerminalComments(comments) {
  return comments
    .map((comment) => comment.body ?? '')
    .filter((body) => body.startsWith(TERMINAL_MARKER_PREFIX))
    .flatMap(readTerminalComment);
}

function readTerminalComment(body) {
  const id = TERMINAL_MARKER.exec(body)?.[1];
  const dataUrl = TERMINAL_DATA_LINK.exec(body)?.[1];
  if (!id || !dataUrl) return [];
  const command = CONSOLE_COMMAND.exec(body)?.[1] ?? null;
  return [
    {
      id,
      kind: TERMINAL_KIND,
      commit: RECORDED_AT_COMMIT.exec(body)?.[1] ?? null,
      commentMarker: describeTerminalMarker(id),
      command,
      files: describeMediaFiles(dataUrl.slice(0, dataUrl.lastIndexOf('/'))),
      summary: command ? `$ ${command}` : '',
    },
  ];
}

// A copy taken at head wins; between two stale copies the later capture wins, and the comment, posted after its capture, wins a tie.
export function combineEvidence(manifestItems, commentItems, headSha) {
  const itemsByKey = new Map(
    manifestItems.map((item) => [describeEvidenceKey(item), item]),
  );
  for (const commentItem of commentItems) {
    const key = describeEvidenceKey(commentItem);
    const manifestItem = itemsByKey.get(key);
    if (!manifestItem || isFresherCopy(commentItem, manifestItem, headSha)) {
      itemsByKey.set(key, commentItem);
    }
  }
  return [...itemsByKey.values()];
}

function describeEvidenceKey(item) {
  const name =
    item.kind === WALKTHROUGH_KIND ? (item.script ?? item.id) : item.id;
  return `${item.kind}:${name}`;
}

function isFresherCopy(commentItem, manifestItem, headSha) {
  if (isCapturedAt(manifestItem, headSha)) return false;
  if (isCapturedAt(commentItem, headSha)) return true;
  return !isCapturedEarlier(commentItem, manifestItem);
}

function isCapturedEarlier(item, otherItem) {
  if (!item.capturedAt || !otherItem.capturedAt) return false;
  return Date.parse(item.capturedAt) < Date.parse(otherItem.capturedAt);
}

function readScreenshotsComment(body) {
  const commit =
    AFTER_COMMIT.exec(body)?.[1] ?? TAKEN_AT_COMMIT.exec(body)?.[1] ?? null;
  const files = {};
  for (const [, url] of body.matchAll(IMAGE_SOURCE)) {
    files[imageKey(url)] = url;
  }
  if (Object.keys(files).length === 0) return [];
  return [
    {
      id: SCREENSHOTS_ITEM_ID,
      kind: SCREENSHOTS_KIND,
      commit,
      commentMarker: SCREENSHOTS_MARKER,
      pages: readPageArguments(body),
      files,
      summary: `${Object.keys(files).length} screenshots`,
    },
  ];
}

// A file name loses the page's slashes, so the page is read from its heading, in pr-screenshots.sh's own argument form.
function readPageArguments(body) {
  return [...body.matchAll(PAGE_HEADING)].map(([, afterPath, beforePath]) =>
    beforePath ? `${beforePath}=${afterPath}` : afterPath,
  );
}

function readWalkthroughComment(body) {
  const commit = RECORDED_AT_COMMIT.exec(body)?.[1] ?? null;
  return splitWalkthroughSections(body).flatMap(({ title, text }) => {
    const script = WALKTHROUGH_SCRIPT.exec(text);
    if (!script) return [];
    const chapters = [...text.matchAll(CHAPTER_LINE)].map(
      ([, clock, chapterTitle]) => ({
        title: chapterTitle.trim(),
        seconds: readClockSeconds(clock),
      }),
    );
    const files = {
      mp4: MP4_LINK.exec(text)?.[1],
      gif: IMAGE_SOURCE_ONCE.exec(text)?.[1],
      player: PLAYER_LINK.exec(text)?.[1],
    };
    return [
      {
        id: script[2],
        kind: WALKTHROUGH_KIND,
        commit,
        commentMarker: WALKTHROUGH_MARKER,
        script: script[1],
        chapters,
        files: Object.fromEntries(
          Object.entries(files).filter(([, url]) => url),
        ),
        summary: `${title}: ${chapters.length} chapters`,
      },
    ];
  });
}

function readClockSeconds(clock) {
  const [minutes, seconds] = clock.split(':').map(Number);
  return minutes * SECONDS_PER_MINUTE + seconds;
}

function splitWalkthroughSections(body) {
  const headings = [...body.matchAll(WALKTHROUGH_HEADING)];
  return headings.map((heading, index) => ({
    title: heading[1].trim(),
    text: body.slice(
      heading.index + heading[0].length,
      headings[index + 1]?.index ?? body.length,
    ),
  }));
}

function imageKey(url) {
  return decodeURIComponent(new URL(url).pathname.split('/').at(-1)).replace(
    PNG_EXTENSION,
    '',
  );
}

function readDataComment(body, { kind, marker, commitPattern, dataLink }) {
  const commit = commitPattern.exec(body)?.[1] ?? null;
  const dataUrl = dataLink.exec(body)?.[1];
  return [...body.matchAll(ITEM_HEADING)].map(([, id]) => ({
    id,
    kind,
    commit,
    commentMarker: marker,
    files: dataUrl ? { data: dataUrl } : {},
    summary: '',
  }));
}
