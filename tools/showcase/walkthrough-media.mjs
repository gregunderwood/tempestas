// Turns recorded walkthroughs into the player's videos.json, the PR comment, and the evidence manifest's items.
// Usage: node tools/showcase/walkthrough-media.mjs player <walkthroughs folder> <player folder> <pr> <commit> <name...>
//        node tools/showcase/walkthrough-media.mjs comment <player folder> <media url base> <marker>
//        node tools/showcase/walkthrough-media.mjs manifest <player folder> <media url base> <marker> <manifest file>

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PLAYER_PAGE = 'index.html';
const PLAYER_DATA = 'videos.json';
const GIF_WIDTH = 800;
const SECONDS_PER_MINUTE = 60;
const WALKTHROUGHS_FOLDER = 'apps/web-e2e/src/walkthroughs';
const POSTER_PATTERN = /^poster-\d+\.png$/;

export function formatClock(seconds) {
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / SECONDS_PER_MINUTE);
  return `${minutes}:${String(wholeSeconds % SECONDS_PER_MINUTE).padStart(2, '0')}`;
}

export function describeWalkthroughFiles(name, posterCount) {
  return {
    file: `${name}.mp4`,
    gif: `${name}.gif`,
    chapters: `${name}.chapters.json`,
    captions: `${name}.captions.vtt`,
    timeline: `${name}.timeline.json`,
    posters: [...Array(posterCount).keys()].map(
      (index) => `${name}.poster-${index + 1}.png`,
    ),
  };
}

// The player reads spec, file and steps, as it does for tools/pr-video.sh; the rest is for the comment and manifest.
export function buildPlayerEntry(summary, chapters, posterCount) {
  return {
    spec: summary.name,
    title: summary.title,
    script: `${WALKTHROUGHS_FOLDER}/${summary.name}.walk.ts`,
    durationSeconds: summary.durationSeconds,
    ...describeWalkthroughFiles(summary.name, posterCount),
    steps: chapters.map((chapter) => ({
      title: chapter.title,
      seconds: chapter.seconds,
    })),
  };
}

function describeWalkthrough(video, mediaUrlBase) {
  return [
    `### ${video.title}`,
    '',
    `\`${video.script}\`, ${formatClock(video.durationSeconds)} long, in ${video.steps.length} chapters:`,
    '',
    ...video.steps.map(
      (step, index) =>
        `${index + 1}. ${formatClock(step.seconds)} ${step.title}`,
    ),
    '',
    `<img src="${mediaUrlBase}/${video.gif}" width="${GIF_WIDTH}">`,
    '',
    `**[Watch in the player](${mediaUrlBase}/${PLAYER_PAGE})**, with a jump to each chapter, speed from 0.25× to 2×, and frame stepping.`,
    '',
    `**[Download the mp4](${mediaUrlBase}/${video.file})**, 1920 × 1080. Captions: [${video.captions}](${mediaUrlBase}/${video.captions}). Every step's measured and planned times: [${video.timeline}](${mediaUrlBase}/${video.timeline}).`,
  ].join('\n');
}

export function renderWalkthroughComment(playerData, mediaUrlBase, marker) {
  return [
    marker,
    '## Walkthrough',
    '',
    `Recorded at \`${playerData.commit}\` by \`tools/showcase/walkthrough.sh\` on a real server with the fake driver, paced for reading: every caption is held long enough to read, and a real wait is sped up with a label giving its real length. GitHub plays the GIF inline; the player and the mp4 are sharp.`,
    '',
    ...playerData.videos.flatMap((video) => [
      describeWalkthrough(video, mediaUrlBase),
      '',
    ]),
  ].join('\n');
}

export function buildManifestItems(
  playerData,
  mediaUrlBase,
  marker,
  capturedAt,
) {
  return playerData.videos.map((video) => ({
    id: video.spec,
    kind: 'walkthrough',
    commit: playerData.commit,
    capturedAt,
    commentMarker: marker,
    script: video.script,
    files: {
      mp4: `${mediaUrlBase}/${video.file}`,
      gif: `${mediaUrlBase}/${video.gif}`,
      player: `${mediaUrlBase}/${PLAYER_PAGE}`,
      poster: `${mediaUrlBase}/${video.posters[video.posters.length - 1]}`,
      chapters: `${mediaUrlBase}/${video.chapters}`,
      captions: `${mediaUrlBase}/${video.captions}`,
      stills: video.posters.map((poster) => `${mediaUrlBase}/${poster}`),
    },
    summary: `${video.title}: ${formatClock(video.durationSeconds)} in ${video.steps.length} chapters`,
  }));
}

// Each capture tool owns its own items, matched by id, and keeps everyone else's.
export function mergeManifestItems(manifest, pullRequest, items) {
  const replacedIds = new Set(items.map((item) => item.id));
  const keptItems = (manifest?.items ?? []).filter(
    (item) => !replacedIds.has(item.id),
  );
  return { pullRequest, items: [...keptItems, ...items] };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function copyWalkthroughFiles(sourceFolder, playerFolder, entry) {
  copyFileSync(join(sourceFolder, entry.file), join(playerFolder, entry.file));
  copyFileSync(
    join(sourceFolder, 'chapters.json'),
    join(playerFolder, entry.chapters),
  );
  copyFileSync(
    join(sourceFolder, 'captions.vtt'),
    join(playerFolder, entry.captions),
  );
  copyFileSync(
    join(sourceFolder, 'timeline.json'),
    join(playerFolder, entry.timeline),
  );
  entry.posters.forEach((poster, index) =>
    copyFileSync(
      join(sourceFolder, `poster-${index + 1}.png`),
      join(playerFolder, poster),
    ),
  );
}

function writePlayerData(
  walkthroughsFolder,
  playerFolder,
  pullRequest,
  commit,
  names,
) {
  const videos = names.map((name) => {
    const sourceFolder = join(walkthroughsFolder, name);
    const posterCount = readdirSync(sourceFolder).filter((file) =>
      POSTER_PATTERN.test(file),
    ).length;
    const entry = buildPlayerEntry(
      readJson(join(sourceFolder, 'walkthrough.json')),
      readJson(join(sourceFolder, 'chapters.json')),
      posterCount,
    );
    copyWalkthroughFiles(sourceFolder, playerFolder, entry);
    return entry;
  });
  writeJson(join(playerFolder, PLAYER_DATA), {
    pullRequest: Number(pullRequest),
    commit,
    kind: 'walkthrough',
    videos,
  });
}

function updateManifest(playerFolder, mediaUrlBase, marker, manifestFile) {
  const playerData = readJson(join(playerFolder, PLAYER_DATA));
  const items = buildManifestItems(
    playerData,
    mediaUrlBase,
    marker,
    new Date().toISOString(),
  );
  const manifest = existsSync(manifestFile) ? readJson(manifestFile) : null;
  mkdirSync(dirname(manifestFile), { recursive: true });
  writeJson(
    manifestFile,
    mergeManifestItems(manifest, playerData.pullRequest, items),
  );
}

const USAGE =
  'Usage: walkthrough-media.mjs player <walkthroughs> <player> <pr> <commit> <name...> | comment <player> <media url base> <marker> | manifest <player> <media url base> <marker> <manifest file>';

const isRunDirectly = import.meta.url === pathToFileURL(process.argv[1]).href;
if (isRunDirectly) {
  const [command, ...options] = process.argv.slice(2);
  if (command === 'player' && options.length >= 5) {
    const [walkthroughsFolder, playerFolder, pullRequest, commit, ...names] =
      options;
    writePlayerData(
      walkthroughsFolder,
      playerFolder,
      pullRequest,
      commit,
      names,
    );
  } else if (command === 'comment' && options.length === 3) {
    const [playerFolder, mediaUrlBase, marker] = options;
    const playerData = readJson(join(playerFolder, PLAYER_DATA));
    process.stdout.write(
      renderWalkthroughComment(playerData, mediaUrlBase, marker),
    );
  } else if (command === 'manifest' && options.length === 4) {
    updateManifest(...options);
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}
