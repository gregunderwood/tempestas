import { API_EXAMPLES_KIND, API_EXAMPLES_MARKER } from './api-examples.mjs';
import { RED_GREEN_KIND, RED_GREEN_MARKER } from './red-green-proof.mjs';

export const SCREENSHOTS_MARKER = '<!-- pr-screenshots -->';
export const SCREENSHOTS_KIND = 'screenshots';
export const SCREENSHOTS_ITEM_ID = 'pr-screenshots';

const AFTER_COMMIT = /after is this PR, `([0-9a-f]{7,40})`/;
const TAKEN_AT_COMMIT = /Taken at `([0-9a-f]{7,40})`/;
const HEAD_COMMIT = /this PR's head, `([0-9a-f]{7,40})`/;
const IMAGE_SOURCE = /<img src="([^"]+)"/g;
const ITEM_HEADING = /^### `([a-z0-9-]+)`\s*$/gm;
const API_DATA_LINK = /\[api\.json\]\((https:[^)\s]+)\)/;
const RED_GREEN_DATA_LINK = /\[red-green\.json\]\((https:[^)\s]+)\)/;
const PNG_EXTENSION = /\.png$/;

const READERS = [
  {
    marker: SCREENSHOTS_MARKER,
    read: readScreenshotsComment,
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
];

// The manifest lives only in the checkout that captured, so another checkout reads the same items back from the PR.
export function readEvidenceFromComments(comments) {
  return READERS.flatMap(({ marker, read }) => {
    const comment = comments.find((candidate) =>
      (candidate.body ?? '').startsWith(marker),
    );
    return comment ? read(comment.body) : [];
  });
}

export function combineEvidence(manifestItems, commentItems) {
  const manifestKinds = new Set(manifestItems.map((item) => item.kind));
  return [
    ...manifestItems,
    ...commentItems.filter((item) => !manifestKinds.has(item.kind)),
  ];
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
      files,
      summary: `${Object.keys(files).length} screenshots`,
    },
  ];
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
