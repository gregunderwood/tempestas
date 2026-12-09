import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { findTempo } from '@tempestas/showcase/pacing.mjs';
import { test, type StackApi } from '../stack';
import { Director } from './director';
import { finishWalkthrough } from './finishing';
import type { Scene } from './script';
import { ScreencastRecorder } from './screencast-recorder';

export interface StackHands {
  stackApi: StackApi;
  browser: Browser;
  baseURL: string | undefined;
}

export interface RecordedStory {
  name: string;
  title: string;
  startAt: string;
  preparePage?: (page: Page) => Promise<void>;
  scenes: Scene[];
}

export interface Walkthrough extends RecordedStory {
  prepare?: (hands: StackHands) => Promise<void>;
  cleanUp?: (hands: StackHands) => Promise<void>;
}

const DEFAULT_OUTPUT_FOLDER = resolve(
  __dirname,
  '../../../../../dist/showcase/walkthroughs',
);
const DEFAULT_TEMPO = 'review';

function findOutputFolder(name: string): string {
  const root =
    process.env['WALKTHROUGH_OUTPUT_FOLDER'] ?? DEFAULT_OUTPUT_FOLDER;
  return resolve(root, name);
}

export async function recordWalkthrough(
  page: Page,
  browser: Browser,
  script: RecordedStory,
): Promise<void> {
  const tempo = findTempo(process.env['WALKTHROUGH_TEMPO'] ?? DEFAULT_TEMPO);
  const folder = findOutputFolder(script.name);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });

  await script.preparePage?.(page);
  await page.goto(script.startAt);
  const recorder = new ScreencastRecorder(page, join(folder, 'frames'));
  await recorder.start();
  const director = new Director(page, tempo, () =>
    recorder.elapsedMilliseconds(),
  );
  const timeline = await director.play(script.scenes);
  await recorder.stop();

  const realtimeVideo = join(folder, `${script.name}.realtime.mp4`);
  await recorder.encode(realtimeVideo);
  const finished = await finishWalkthrough(
    browser,
    script,
    folder,
    realtimeVideo,
    timeline,
    tempo,
  );
  console.log(
    `${script.name}: ${finished.durationSeconds.toFixed(1)} s at the ${tempo.name} tempo, ${recorder.droppedFrames()} early frames dropped, in ${folder}`,
  );
  finished.warnings.forEach((warning) => console.warn(`  ${warning}`));
}

// Each walkthrough is one Playwright test, so it runs on the e2e stack with the stack specs' fixtures.
export function walkthrough(script: Walkthrough): void {
  test.describe(script.title, () => {
    test.beforeAll(({ stackApi, browser }, { project }) =>
      script.prepare?.({ stackApi, browser, baseURL: project.use.baseURL }),
    );

    test.afterAll(({ stackApi, browser }, { project }) =>
      script.cleanUp?.({ stackApi, browser, baseURL: project.use.baseURL }),
    );

    test(script.name, async ({ page, browser }) => {
      await recordWalkthrough(page, browser, script);
    });
  });
}
