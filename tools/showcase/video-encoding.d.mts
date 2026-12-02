export interface FrameSize {
  width: number;
  height: number;
}

export const FRAME_SIZE: FrameSize;
export const FRAMES_PER_SECOND: number;
export const H264_OPTIONS: string[];
export function readFfmpegPath(
  environment?: Record<string, string | undefined>,
): string;
export function readFfprobePath(
  environment?: Record<string, string | undefined>,
): string;
