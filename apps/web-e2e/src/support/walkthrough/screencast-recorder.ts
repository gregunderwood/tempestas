import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Page } from '@playwright/test';
import {
  findOutputFrameIndex,
  isSize,
  listFileForEachOutputFrame,
  readJpegSize,
  type KeptFrame,
} from '@tempestas/showcase/frame-timeline.mjs';

export const FRAME_SIZE = { width: 1920, height: 1080 };
export const FRAMES_PER_SECOND = 30;
const JPEG_QUALITY = 92;
// JPEG frames are full range; players expect video range, or the colours wash out.
const JPEG_TO_VIDEO_RANGE = 'scale=in_range=full:out_range=tv,format=yuv420p';

export function readFfmpegPath(): string {
  return process.env['FFMPEG'] || 'ffmpeg';
}

export const H264_OPTIONS = [
  '-c:v',
  'libx264',
  '-crf',
  '18',
  '-preset',
  'medium',
  '-pix_fmt',
  'yuv420p',
  '-movflags',
  '+faststart',
];

// Frames go to disk as they arrive and are encoded after, so a slow encoder never holds the screencast back.
export class ScreencastRecorder {
  private startedAt = 0;
  private readonly keptFrames: KeptFrame[] = [];
  private droppedFrameCount = 0;

  constructor(
    private readonly page: Page,
    private readonly framesFolder: string,
  ) {}

  async start(): Promise<void> {
    rmSync(this.framesFolder, { recursive: true, force: true });
    mkdirSync(this.framesFolder, { recursive: true });
    this.startedAt = performance.now();
    await this.page.screencast.start({
      size: FRAME_SIZE,
      quality: JPEG_QUALITY,
      onFrame: (frame) => this.keepFrame(frame.data),
    });
  }

  elapsedMilliseconds(): number {
    return performance.now() - this.startedAt;
  }

  droppedFrames(): number {
    return this.droppedFrameCount;
  }

  async stop(): Promise<void> {
    const stoppedAt = performance.now();
    await this.page.screencast.stop();
    const lastFrame = this.keptFrames[this.keptFrames.length - 1];
    if (!lastFrame)
      throw new Error('the screencast sent no frame of the right size');
    this.keptFrames.push({
      file: lastFrame.file,
      outputFrameIndex: findOutputFrameIndex(
        stoppedAt,
        this.startedAt,
        FRAMES_PER_SECOND,
      ),
    });
  }

  async encode(videoPath: string): Promise<void> {
    const ffmpeg = spawn(
      readFfmpegPath(),
      [
        '-v',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        String(FRAMES_PER_SECOND),
        '-c:v',
        'mjpeg',
        '-i',
        '-',
        '-vf',
        JPEG_TO_VIDEO_RANGE,
        ...H264_OPTIONS,
        videoPath,
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
    for (const file of listFileForEachOutputFrame(this.keptFrames)) {
      const isBufferFull = !ffmpeg.stdin.write(readFileSync(file));
      if (isBufferFull) await once(ffmpeg.stdin, 'drain');
    }
    ffmpeg.stdin.end();
    const [exitCode] = await once(ffmpeg, 'close');
    if (exitCode !== 0) throw new Error(`ffmpeg could not encode ${videoPath}`);
    rmSync(this.framesFolder, { recursive: true, force: true });
  }

  // The first frames come at the window's size, before the viewport applies, and an odd height stops libx264.
  private keepFrame(jpeg: Buffer): void {
    if (!isSize(readJpegSize(jpeg), FRAME_SIZE)) {
      this.droppedFrameCount++;
      return;
    }
    const outputFrameIndex = findOutputFrameIndex(
      performance.now(),
      this.startedAt,
      FRAMES_PER_SECOND,
    );
    const file = join(this.framesFolder, `${outputFrameIndex}.jpg`);
    writeFileSync(file, jpeg);
    this.keptFrames.push({ file, outputFrameIndex });
  }
}
