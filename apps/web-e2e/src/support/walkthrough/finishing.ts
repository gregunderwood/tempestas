import { findCaptionsCoveringSubjects } from '@tempestas/showcase/caption-placement.mjs';
import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from '@playwright/test';
import {
  chapterCardMilliseconds,
  chapterCrossfadeMilliseconds,
  findBudgetOverruns,
  type Tempo,
} from '@tempestas/showcase/pacing.mjs';
import {
  buildChapters,
  buildTimelapseFilter,
  listPosterSeconds,
  renderCaptionsVtt,
  toOutputMilliseconds,
} from '@tempestas/showcase/walkthrough-timeline.mjs';
import {
  FRAMES_PER_SECOND,
  H264_OPTIONS,
  readFfmpegPath,
} from '@tempestas/showcase/video-encoding.mjs';
import type { Timeline } from './director';
import { renderTimelapseBadgePage } from './overlays';

export interface FinishedWalkthrough {
  videoFile: string;
  posterFiles: string[];
  warnings: string[];
  durationSeconds: number;
}

const MILLISECONDS_PER_SECOND = 1000;
const BADGE_DEVICE_SCALE = 1.5;

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Rendered by the browser, so the badge has the same fonts, and the emoji, as the captions.
async function renderBadges(
  browser: Browser,
  timeline: Timeline,
  folder: string,
): Promise<string[]> {
  const page = await browser.newPage({ deviceScaleFactor: BADGE_DEVICE_SCALE });
  try {
    const badgeFiles: string[] = [];
    for (const [index, timelapse] of timeline.timelapses.entries()) {
      const badgeFile = join(folder, `timelapse-badge-${index + 1}.png`);
      await page.setContent(renderTimelapseBadgePage(timelapse.label));
      await page
        .locator('.badge')
        .screenshot({ path: badgeFile, omitBackground: true });
      badgeFiles.push(badgeFile);
    }
    return badgeFiles;
  } finally {
    await page.close();
  }
}

function squeezeTimelapses(
  realtimeVideo: string,
  badgeFiles: string[],
  timeline: Timeline,
  videoFile: string,
): void {
  const filter = buildTimelapseFilter(
    timeline.timelapses,
    timeline.endMilliseconds,
    FRAMES_PER_SECOND,
  );
  execFileSync(readFfmpegPath(), [
    '-v',
    'error',
    '-y',
    '-i',
    realtimeVideo,
    ...badgeFiles.flatMap((badgeFile) => ['-i', badgeFile]),
    '-filter_complex',
    filter,
    '-map',
    '[walkthrough]',
    ...H264_OPTIONS,
    videoFile,
  ]);
}

// With nothing to squeeze, the real-time video is the final one, not encoded a second time.
async function makeFinalVideo(
  browser: Browser,
  timeline: Timeline,
  folder: string,
  realtimeVideo: string,
  videoFile: string,
): Promise<void> {
  if (timeline.timelapses.length === 0) {
    renameSync(realtimeVideo, videoFile);
    return;
  }
  const badgeFiles = await renderBadges(browser, timeline, folder);
  squeezeTimelapses(realtimeVideo, badgeFiles, timeline, videoFile);
}

function capturePosters(
  videoFile: string,
  posterSeconds: number[],
  folder: string,
): string[] {
  return posterSeconds.map((seconds, index) => {
    const posterFile = join(folder, `poster-${index + 1}.png`);
    execFileSync(readFfmpegPath(), [
      '-v',
      'error',
      '-y',
      '-ss',
      String(seconds),
      '-i',
      videoFile,
      '-frames:v',
      '1',
      posterFile,
    ]);
    return posterFile;
  });
}

function measureScenes(
  timeline: Timeline,
): { title: string; milliseconds: number }[] {
  return timeline.scenes.map((scene) => ({
    title: scene.title,
    milliseconds:
      toOutputMilliseconds(scene.toMilliseconds, timeline.timelapses) -
      toOutputMilliseconds(scene.fromMilliseconds, timeline.timelapses),
  }));
}

export interface WalkthroughName {
  name: string;
  title: string;
}

export async function finishWalkthrough(
  browser: Browser,
  { name, title }: WalkthroughName,
  folder: string,
  realtimeVideo: string,
  timeline: Timeline,
  tempo: Tempo,
): Promise<FinishedWalkthrough> {
  const videoFile = join(folder, `${name}.mp4`);
  await makeFinalVideo(browser, timeline, folder, realtimeVideo, videoFile);

  const chapters = buildChapters(timeline.chapters, timeline.timelapses);
  const durationSeconds =
    toOutputMilliseconds(timeline.endMilliseconds, timeline.timelapses) /
    MILLISECONDS_PER_SECOND;
  const cardSeconds =
    (chapterCardMilliseconds(tempo) + chapterCrossfadeMilliseconds()) /
    MILLISECONDS_PER_SECOND;
  const posterFiles = capturePosters(
    videoFile,
    listPosterSeconds(chapters, cardSeconds, durationSeconds),
    folder,
  );
  const warnings = [
    ...findBudgetOverruns(measureScenes(timeline)),
    ...findCaptionsCoveringSubjects(timeline.captionPlacements),
  ];

  writeJson(join(folder, 'chapters.json'), chapters);
  writeFileSync(
    join(folder, 'captions.vtt'),
    renderCaptionsVtt(timeline.captions, timeline.timelapses),
  );
  writeJson(join(folder, 'walkthrough.json'), {
    name,
    title,
    tempo: tempo.name,
    durationSeconds,
  });
  writeJson(join(folder, 'timeline.json'), {
    tempo: tempo.name,
    ...timeline,
    warnings,
  });
  return { videoFile, posterFiles, warnings, durationSeconds };
}
