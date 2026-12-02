// Joins each spec's test videos into one mp4, and notes where each test starts in it.
// Usage: node tools/pr-video/join-test-videos.mjs <videos folder> <ffmpeg>

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TEST_VIDEOS_SUFFIX = '.test-videos.json';
const TEST_STARTS_SUFFIX = '.test-starts.json';
const SEGMENTS_FOLDER = 'segments';
const FRAMES_PER_SECOND = 25;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const STEP_TIME_DECIMALS = 2;
const DURATION_PATTERN = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/;

export function readDurationSeconds(ffmpegReport) {
  const match = DURATION_PATTERN.exec(ffmpegReport);
  if (!match) throw new Error('ffmpeg reported no duration');
  const [hours, minutes, seconds] = match.slice(1).map(Number);
  return hours * SECONDS_PER_HOUR + minutes * SECONDS_PER_MINUTE + seconds;
}

export function listTestStarts(testVideos, durationsInSeconds) {
  let elapsedSeconds = 0;
  return testVideos.map((testVideo, index) => {
    const seconds = Number(elapsedSeconds.toFixed(STEP_TIME_DECIMALS));
    elapsedSeconds += durationsInSeconds[index];
    return { title: testVideo.title, seconds };
  });
}

// Constant frames and one codec for every segment, so the segments join without re-encoding.
function encodeSegment(ffmpeg, webmPath, mp4Path) {
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-y',
    '-i',
    webmPath,
    '-vf',
    `fps=${FRAMES_PER_SECOND}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-an',
    mp4Path,
  ]);
}

function measureSeconds(ffmpeg, mp4Path) {
  const report = spawnSync(ffmpeg, ['-hide_banner', '-i', mp4Path], {
    encoding: 'utf8',
  });
  return readDurationSeconds(report.stderr);
}

function concatenate(ffmpeg, segmentPaths, listPath, outputPath) {
  const list = segmentPaths.map((path) => `file '${path}'`).join('\n');
  writeFileSync(listPath, `${list}\n`);
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    outputPath,
  ]);
}

function joinSpec(videosFolder, spec, ffmpeg) {
  const segmentsFolder = join(videosFolder, SEGMENTS_FOLDER);
  mkdirSync(segmentsFolder, { recursive: true });
  const testVideos = JSON.parse(
    readFileSync(join(videosFolder, `${spec}${TEST_VIDEOS_SUFFIX}`), 'utf8'),
  );
  const segmentPaths = testVideos.map((testVideo) => {
    const segmentPath = join(
      segmentsFolder,
      testVideo.file.replace(/\.webm$/, '.mp4'),
    );
    encodeSegment(ffmpeg, join(videosFolder, testVideo.file), segmentPath);
    return segmentPath;
  });
  const durations = segmentPaths.map((path) => measureSeconds(ffmpeg, path));
  concatenate(
    ffmpeg,
    segmentPaths,
    join(segmentsFolder, `${spec}.list`),
    join(videosFolder, `${spec}.mp4`),
  );
  writeFileSync(
    join(videosFolder, `${spec}${TEST_STARTS_SUFFIX}`),
    `${JSON.stringify(listTestStarts(testVideos, durations), null, 2)}\n`,
  );
}

function joinAllSpecs(videosFolder, ffmpeg) {
  const specs = readdirSync(videosFolder)
    .filter((name) => name.endsWith(TEST_VIDEOS_SUFFIX))
    .map((name) => name.slice(0, -TEST_VIDEOS_SUFFIX.length));
  for (const spec of specs) {
    joinSpec(videosFolder, spec, ffmpeg);
    console.log(`  ${spec}.mp4`);
  }
}

const isRunDirectly = import.meta.url === pathToFileURL(process.argv[1]).href;
if (isRunDirectly) {
  const [videosFolder, ffmpeg] = process.argv.slice(2);
  if (!videosFolder || !ffmpeg) {
    console.error('Usage: join-test-videos.mjs <videos folder> <ffmpeg>');
    process.exit(2);
  }
  joinAllSpecs(videosFolder, ffmpeg);
}
