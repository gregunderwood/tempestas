// How every showcase video is encoded, so a walkthrough and a reel join without re-encoding.

import { dirname, join } from 'node:path';

export const FRAME_SIZE = { width: 1920, height: 1080 };
export const FRAMES_PER_SECOND = 30;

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

export function readFfmpegPath(environment = process.env) {
  return environment['FFMPEG'] || 'ffmpeg';
}

// ffprobe ships beside ffmpeg, so a custom FFMPEG brings its own.
export function readFfprobePath(environment = process.env) {
  if (environment['FFPROBE']) return environment['FFPROBE'];
  const ffmpeg = readFfmpegPath(environment);
  return ffmpeg.includes('/') ? join(dirname(ffmpeg), 'ffprobe') : 'ffprobe';
}
