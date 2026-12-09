// Renders a PR's storyboard into a reel that plays by itself, and writes its comment and manifest item.
// Usage, from tools/showcase/reel.sh:
//   reel.mjs render <pr>                                          render dist/showcase/<pr>/storyboard.json into dist/showcase/<pr>/reel/, refusing if any media fails to download
//   reel.mjs preview <pr>                                         the same, leaving out a part whose media fails to download
//   reel.mjs comment <pr> <media url base> <marker> <commenting pr>   print the Reel comment
//   reel.mjs manifest <pr> <media url base> <marker>              record the reel in dist/showcase/<pr>/manifest.json

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { mediaFileName } from './present.mjs';
import { renderCardPage, renderOverlayPage } from './reel-cards.mjs';
import {
  buildCardArguments,
  buildClipArguments,
  buildJoinArguments,
  buildPanArguments,
  buildPosterArguments,
  buildSoundtrackArguments,
  buildWipeArguments,
  findPanDistance,
  readPngSize,
  renderConcatList,
} from './reel-filters.mjs';
import {
  LEFT_OUT_REASONS,
  REEL_SECONDS_AT_LEAST,
  REEL_SECONDS_AT_MOST,
  SCREENSHOT_TIMING,
  listNarrationPlacements,
  planReel,
} from './reel-plan.mjs';
import { POLLY_VOICE, findVoicedClips } from './narration-audio.mjs';
import {
  NARRATION_FILE,
  readNarratedStoryboard,
  warnOfOrphanedEdits,
} from './narration.mjs';
import { recordManifestItems } from './showcase-manifest.mjs';
import { shortenCommit } from './storyboard.mjs';
import { formatClock } from './walkthrough-media.mjs';
import {
  FRAME_SIZE,
  readFfmpegPath,
  readFfprobePath,
} from './video-encoding.mjs';

export const REEL_KIND = 'reel';
export const REEL_ITEM_ID = 'reel';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PLAYER_TEMPLATE = join(REPOSITORY_ROOT, 'tools/pr-video/player.html');
const SILENT_REEL_FILE = 'reel-silent.mp4';
const PLAYER_FILES = {
  page: 'index.html',
  data: 'videos.json',
  video: 'reel.mp4',
  gif: 'reel.gif',
  poster: 'reel-poster.png',
};
const GIF_WIDTH = 800;
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_FIRST_PAUSE_MILLISECONDS = 2000;
const POSTER_SHARE_OF_TITLE_CARD = 0.6;
const NARRATION_COLUMN_WIDTH = 13;

const USAGE = `Usage, from tools/showcase/reel.sh:
  reel.mjs render <pr>
  reel.mjs preview <pr>
  reel.mjs comment <pr> <media url base> <marker> <commenting pr>
  reel.mjs manifest <pr> <media url base> <marker>`;

const COMMANDS = {
  render: {
    argumentCount: 1,
    run: (pullRequest) =>
      renderReel(pullRequest, { isMissingMediaAllowed: false }),
  },
  preview: {
    argumentCount: 1,
    run: (pullRequest) =>
      renderReel(pullRequest, { isMissingMediaAllowed: true }),
  },
  comment: { argumentCount: 4, run: printReelComment },
  manifest: { argumentCount: 3, run: recordReelInManifest },
};

const CLIP_LAYOUTS = ['walkthrough', 'terminal'];
const CLIP_NAMES = {
  walkthrough: { one: 'the walkthrough plays', many: 'each walkthrough plays' },
  terminal: {
    one: 'the terminal session plays',
    many: 'each terminal session plays',
  },
};

const SEGMENT_ENCODERS = {
  card: encodeCardSegment,
  screenshots: encodeScreenshotsSegment,
  walkthrough: encodeClipSegment,
  terminal: encodeClipSegment,
};

export function describeReelPaths(pullRequest) {
  const showcaseDir = join(
    REPOSITORY_ROOT,
    'dist',
    'showcase',
    String(pullRequest),
  );
  const reelDir = join(showcaseDir, 'reel');
  return {
    storyboard: join(showcaseDir, 'storyboard.json'),
    narration: join(showcaseDir, NARRATION_FILE),
    reelDir,
    deckDir: join(showcaseDir, 'deck'),
    plan: join(reelDir, 'reel.json'),
    mediaDir: join(reelDir, 'media'),
    picturesDir: join(reelDir, 'pictures'),
    segmentsDir: join(reelDir, 'segments'),
    playerDir: join(reelDir, 'player'),
  };
}

export function listReelMedia(storyboard) {
  return [
    ...new Set(
      storyboard.scenes.flatMap((scene) => {
        if (scene.layout === 'screenshots') {
          return [scene.content.desktop.before, scene.content.desktop.after];
        }
        if (CLIP_LAYOUTS.includes(scene.layout)) return [scene.content.video];
        return [];
      }),
    ),
  ].filter(Boolean);
}

export function buildPlayerData(plan) {
  return {
    pullRequest: plan.pullRequest,
    commit: shortenCommit(plan.head),
    kind: REEL_KIND,
    videos: [
      {
        spec: REEL_ITEM_ID,
        title: plan.title,
        file: PLAYER_FILES.video,
        durationSeconds: plan.totalSeconds,
        steps: plan.segments.map((segment) => ({
          title: segment.title,
          seconds: segment.startsAt,
        })),
      },
    ],
  };
}

export function renderReelComment({
  plan,
  mediaUrlBase,
  marker,
  commentingPullRequest,
}) {
  const isOnOwnPullRequest = commentingPullRequest === plan.pullRequest;
  const subject = isOnOwnPullRequest ? 'this PR' : `PR #${plan.pullRequest}`;
  const lines = [
    marker,
    isOnOwnPullRequest ? '## Reel' : `## Reel of #${plan.pullRequest}`,
    '',
    `A ${formatClock(plan.totalSeconds)} reel of ${subject} that plays by itself, made by \`tools/showcase/reel.sh\` from its storyboard at head \`${shortenCommit(plan.head)}\`. ${describePace(plan)}${describeNarration(plan)}`,
    ...describeCapturedElsewhere(plan),
    '',
    ...plan.segments.map(
      (segment, index) =>
        `${index + 1}. ${formatClock(segment.startsAt)} ${segment.title}`,
    ),
    '',
    `<img src="${mediaUrlBase}/${PLAYER_FILES.gif}" width="${GIF_WIDTH}">`,
    '',
    `**[Watch in the player](${mediaUrlBase}/${PLAYER_FILES.page})**, with a jump to each part, speed from 0.25× to 2×, and frame stepping.`,
    '',
    `**[Download the mp4](${mediaUrlBase}/${PLAYER_FILES.video})**, ${FRAME_SIZE.width} × ${FRAME_SIZE.height}.`,
  ];
  const leftOut = plan.leftOut.filter(
    (item) => item.reason !== LEFT_OUT_REASONS.insideClip,
  );
  if (leftOut.length > 0) {
    lines.push(
      '',
      `Not in the reel: ${leftOut.map((item) => `\`${item.id}\` (${item.reason})`).join(', ')}.`,
    );
  }
  return lines.join('\n') + '\n';
}

function describePace(plan) {
  const cards = 'Each card is held long enough to read';
  const clipNames = CLIP_LAYOUTS.flatMap((kind) => {
    const count = plan.segments.filter(
      (segment) => segment.kind === kind,
    ).length;
    return count === 0 ? [] : [CLIP_NAMES[kind][count === 1 ? 'one' : 'many']];
  });
  if (clipNames.length === 0) return `${cards}.`;
  return `${cards}; ${clipNames.join(' and ')} at its recorded pace.`;
}

export function describeNarration(plan) {
  const narratedCount = plan.segments.filter(
    (segment) => segment.narration,
  ).length;
  if (narratedCount === 0) return '';
  return ` ${narratedCount} of its ${plan.segments.length} parts are narrated by Amazon Polly's ${POLLY_VOICE.voiceId} voice, each part held until its narration ends.`;
}

function describeCapturedElsewhere(plan) {
  const capturedElsewhere = plan.segments.filter(
    (segment) => segment.staleCommits?.length > 0,
  );
  if (capturedElsewhere.length === 0) return [];
  return [
    '',
    `Captured at another commit than head, and marked so on screen: ${capturedElsewhere.map((segment) => `\`${segment.id}\` at \`${segment.staleCommits.join('`, `')}\``).join(', ')}.`,
  ];
}

export function buildReelManifestItem({
  plan,
  mediaUrlBase,
  marker,
  capturedAt,
}) {
  return {
    id: REEL_ITEM_ID,
    kind: REEL_KIND,
    commit: shortenCommit(plan.head),
    capturedAt,
    commentMarker: marker,
    files: {
      mp4: `${mediaUrlBase}/${PLAYER_FILES.video}`,
      gif: `${mediaUrlBase}/${PLAYER_FILES.gif}`,
      player: `${mediaUrlBase}/${PLAYER_FILES.page}`,
      poster: `${mediaUrlBase}/${PLAYER_FILES.poster}`,
    },
    summary: `Reel: ${formatClock(plan.totalSeconds)} in ${plan.segments.length} parts`,
  };
}

// A posted reel must hold everything the storyboard allows, so only a preview may lose a part to a failed download.
async function renderReel(pullRequestNumber, { isMissingMediaAllowed }) {
  const paths = describeReelPaths(pullRequestNumber);
  const storyboard = readStoryboard(paths, pullRequestNumber);
  prepareFolders(paths);
  const mediaUrls = listReelMedia(storyboard);
  const mediaFiles = await downloadMedia(mediaUrls, paths);
  if (!isMissingMediaAllowed) requireEveryDownload(mediaUrls, mediaFiles);
  const plan = planReel(
    storyboard,
    describeDownloadedMedia(mediaFiles),
    describeNarrationClips(storyboard, paths),
  );
  writeJson(paths.plan, plan);
  await renderPictures(plan, paths);
  const segmentFiles = plan.segments.map((segment, index) =>
    encodeSegment(segment, index, { paths, mediaFiles }),
  );
  writePlayer(plan, segmentFiles, paths);
  reportReel(plan, paths);
}

export function readStoryboard(paths, pullRequestNumber) {
  if (!existsSync(paths.storyboard)) {
    throw new Error(
      `there is no ${paths.storyboard}. Run tools/showcase/present.sh ${pullRequestNumber} first.`,
    );
  }
  return warnOfOrphanedEdits(readNarratedStoryboard(paths));
}

function prepareFolders(paths) {
  for (const folder of [
    paths.mediaDir,
    paths.picturesDir,
    paths.segmentsDir,
    paths.playerDir,
  ]) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
  }
}

async function downloadMedia(urls, paths) {
  const mediaFiles = {};
  for (const url of urls) {
    const bytes = await fetchWithRetries(url);
    if (!bytes) {
      console.warn(
        `warning: ${url} did not download after ${DOWNLOAD_ATTEMPTS} tries`,
      );
      continue;
    }
    const file = join(paths.mediaDir, mediaFileName(url));
    writeFileSync(file, bytes);
    mediaFiles[url] = file;
  }
  return mediaFiles;
}

function requireEveryDownload(mediaUrls, mediaFiles) {
  const missingUrls = mediaUrls.filter((url) => !mediaFiles[url]);
  if (missingUrls.length === 0) return;
  throw new Error(
    `${missingUrls.join(', ')} did not download, so the reel would lose a part. Run it again, or preview it with --local.`,
  );
}

// GitHub's raw screenshot links answer 503 now and then under load, so each retry waits longer.
async function fetchWithRetries(url) {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    const bytes = await fetchOnce(url);
    if (bytes) return bytes;
    if (attempt < DOWNLOAD_ATTEMPTS) {
      await pause(DOWNLOAD_FIRST_PAUSE_MILLISECONDS * attempt);
    }
  }
  return null;
}

async function fetchOnce(url) {
  try {
    const response = await fetch(url);
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function describeNarrationClips(storyboard, paths) {
  return Object.fromEntries(
    Object.entries(findVoicedClips(storyboard, paths.deckDir)).map(
      ([sceneId, clip]) => {
        const file = join(paths.deckDir, clip);
        return [sceneId, { file, seconds: measureMediaSeconds(file) }];
      },
    ),
  );
}

function describeDownloadedMedia(mediaFiles) {
  return Object.fromEntries(
    Object.entries(mediaFiles).map(([url, file]) => [
      url,
      { seconds: isVideo(file) ? measureMediaSeconds(file) : null },
    ]),
  );
}

function isVideo(file) {
  return file.endsWith('.mp4');
}

function measureMediaSeconds(file) {
  const output = execFileSync(
    readFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' },
  );
  return Number(output.trim());
}

// Shot by the same Chrome the walkthroughs record with, so cards and captions share their fonts.
async function renderPictures(plan, paths) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: FRAME_SIZE });
    for (const [index, segment] of plan.segments.entries()) {
      for (const [name, picture] of Object.entries(
        describeSegmentPictures(segment),
      )) {
        await page.setContent(picture.html);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: picturePath(paths, index, name),
          omitBackground: picture.isOverlay,
        });
      }
    }
  } finally {
    await browser.close();
  }
}

function describeSegmentPictures(segment) {
  if (segment.kind === 'card') {
    return {
      card: {
        html: renderCardPage(segment.card, segment.isDetailed),
        isOverlay: false,
      },
    };
  }
  if (segment.clip) {
    return {
      overlay: overlayPicture({ staleNote: segment.clip.staleNote }),
    };
  }
  const { page, before, staleNote } = segment.screenshots;
  if (!before) return { after: overlayPicture({ label: page, staleNote }) };
  return {
    before: overlayPicture({ label: `Before · ${page}`, staleNote }),
    after: overlayPicture({ label: `After · ${page}`, staleNote }),
  };
}

function overlayPicture(overlay) {
  return { html: renderOverlayPage(overlay), isOverlay: true };
}

function picturePath(paths, index, name) {
  return join(
    paths.picturesDir,
    `${String(index + 1).padStart(2, '0')}-${name}.png`,
  );
}

function encodeSegment(segment, index, context) {
  const output = join(
    context.paths.segmentsDir,
    `${String(index + 1).padStart(2, '0')}-${segment.kind}.mp4`,
  );
  runFfmpeg(SEGMENT_ENCODERS[segment.kind](segment, index, output, context));
  return output;
}

function encodeCardSegment(segment, index, output, { paths }) {
  return buildCardArguments({
    image: picturePath(paths, index, 'card'),
    seconds: segment.seconds,
    output,
  });
}

function encodeScreenshotsSegment(
  segment,
  index,
  output,
  { paths, mediaFiles },
) {
  const before = mediaFiles[segment.screenshots.before];
  const after = mediaFiles[segment.screenshots.after];
  if (!before) {
    return buildPanArguments({
      image: after,
      overlay: picturePath(paths, index, 'after'),
      seconds: segment.seconds,
      panDistance: findPanDistance([readImageSize(after)], segment.seconds),
      output,
    });
  }
  return buildWipeArguments({
    before,
    after,
    beforeOverlay: picturePath(paths, index, 'before'),
    afterOverlay: picturePath(paths, index, 'after'),
    panDistance: findPanDistance(
      [readImageSize(before), readImageSize(after)],
      SCREENSHOT_TIMING.beforeSeconds,
    ),
    afterSeconds:
      segment.seconds -
      SCREENSHOT_TIMING.beforeSeconds -
      SCREENSHOT_TIMING.wipeSeconds,
    output,
  });
}

function encodeClipSegment(segment, index, output, { paths, mediaFiles }) {
  return buildClipArguments({
    clip: mediaFiles[segment.clip.video],
    overlay: picturePath(paths, index, 'overlay'),
    seconds: segment.seconds,
    recordedSeconds: segment.clip.recordedSeconds,
    output,
  });
}

function readImageSize(file) {
  const size = readPngSize(readFileSync(file));
  if (!size) throw new Error(`${file} is not a PNG`);
  return size;
}

function writePlayer(plan, segmentFiles, paths) {
  const listFile = join(paths.segmentsDir, 'segments.txt');
  writeFileSync(listFile, renderConcatList(segmentFiles));
  const video = join(paths.playerDir, PLAYER_FILES.video);
  const silentVideo = join(paths.segmentsDir, SILENT_REEL_FILE);
  runFfmpeg(buildJoinArguments({ listFile, output: silentVideo }));
  addSoundtrack(plan, silentVideo, video);
  runFfmpeg(
    buildPosterArguments({
      video,
      atSeconds: plan.segments[0].seconds * POSTER_SHARE_OF_TITLE_CARD,
      output: join(paths.playerDir, PLAYER_FILES.poster),
    }),
  );
  copyFileSync(PLAYER_TEMPLATE, join(paths.playerDir, PLAYER_FILES.page));
  writeJson(join(paths.playerDir, PLAYER_FILES.data), buildPlayerData(plan));
}

function addSoundtrack(plan, silentVideo, video) {
  const placements = listNarrationPlacements(plan);
  if (placements.length === 0) {
    copyFileSync(silentVideo, video);
    return;
  }
  runFfmpeg(
    buildSoundtrackArguments({ video: silentVideo, placements, output: video }),
  );
}

function reportReel(plan, paths) {
  console.log(
    `\nThe reel: ${formatClock(plan.totalSeconds)} in ${plan.segments.length} parts.`,
  );
  for (const segment of plan.segments) {
    console.log(
      `  ${formatClock(segment.startsAt)}  ${segment.seconds.toFixed(1).padStart(5)} s  ${segment.kind.padEnd(11)} ${describeSegmentNarration(segment)}  ${segment.title}`,
    );
  }
  for (const item of plan.leftOut) {
    console.log(`Not in the reel: ${item.id}: ${item.reason}.`);
  }
  if (plan.isOverLength) {
    console.warn(
      `warning: the reel runs ${plan.totalSeconds} s, over ${REEL_SECONDS_AT_MOST} s, because its walkthrough alone is that long. Record a shorter walkthrough.`,
    );
  }
  if (plan.isShort) {
    console.log(
      `It runs under ${REEL_SECONDS_AT_LEAST} s, since the storyboard has no more to show.`,
    );
  }
  console.log(`  ${join(paths.playerDir, PLAYER_FILES.video)}`);
}

function describeSegmentNarration(segment) {
  if (!segment.narration) return 'silent'.padEnd(NARRATION_COLUMN_WIDTH);
  return `voice ${segment.narration.seconds.toFixed(1)} s`.padEnd(
    NARRATION_COLUMN_WIDTH,
  );
}

function printReelComment(
  pullRequestNumber,
  mediaUrlBase,
  marker,
  commentingPullRequest,
) {
  const paths = describeReelPaths(pullRequestNumber);
  process.stdout.write(
    renderReelComment({
      plan: readJson(paths.plan),
      mediaUrlBase,
      marker,
      commentingPullRequest: Number(commentingPullRequest),
    }),
  );
}

function recordReelInManifest(pullRequestNumber, mediaUrlBase, marker) {
  const paths = describeReelPaths(pullRequestNumber);
  const item = buildReelManifestItem({
    plan: readJson(paths.plan),
    mediaUrlBase,
    marker,
    capturedAt: new Date().toISOString(),
  });
  console.log(`  ${recordManifestItems(pullRequestNumber, [item])}`);
}

function runFfmpeg(ffmpegArguments) {
  execFileSync(readFfmpegPath(), ffmpegArguments, {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function parseArguments(commandLine) {
  const [commandName, pullRequestArgument, ...rest] = commandLine;
  const command = COMMANDS[commandName];
  const pullRequest = Number(pullRequestArgument);
  if (
    !command ||
    !Number.isInteger(pullRequest) ||
    pullRequest < 1 ||
    rest.length !== command.argumentCount - 1
  ) {
    throw new Error(USAGE);
  }
  return { command, pullRequest, rest };
}

async function main() {
  const { command, pullRequest, rest } = parseArguments(process.argv.slice(2));
  await command.run(pullRequest, ...rest);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  main().catch((error) => {
    console.error(`reel: ${error.message}`);
    process.exit(1);
  });
}
