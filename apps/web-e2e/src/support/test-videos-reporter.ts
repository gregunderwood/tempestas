import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

interface TestVideo {
  title: string;
  file: string;
}

interface TestVideosOptions {
  videosFolder: string;
}

const VIDEO_ATTACHMENT = 'video';
const TEST_VIDEOS_SUFFIX = '.test-videos.json';

// Collects each test's video in run order, so tools/pr-video.sh can join a spec's tests into one video with steps.
export default class TestVideosReporter implements Reporter {
  private readonly videosBySpec = new Map<string, TestVideo[]>();
  private readonly videosFolder: string;

  constructor({ videosFolder }: TestVideosOptions) {
    this.videosFolder = videosFolder;
  }

  onBegin(): void {
    mkdirSync(this.videosFolder, { recursive: true });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const recording = result.attachments.find(
      (attachment) => attachment.name === VIDEO_ATTACHMENT,
    );
    if (!recording?.path) return;
    const spec = basename(test.location.file);
    const specVideos = this.videosBySpec.get(spec) ?? [];
    const file = `${spec}.${specVideos.length + 1}.webm`;
    copyFileSync(recording.path, join(this.videosFolder, file));
    specVideos.push({ title: test.title, file });
    this.videosBySpec.set(spec, specVideos);
  }

  onEnd(): void {
    for (const [spec, specVideos] of this.videosBySpec) {
      writeFileSync(
        join(this.videosFolder, `${spec}${TEST_VIDEOS_SUFFIX}`),
        `${JSON.stringify(specVideos, null, 2)}\n`,
      );
    }
  }
}
