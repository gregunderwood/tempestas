export interface FrameSize {
  width: number;
  height: number;
}

export interface KeptFrame {
  file: string;
  outputFrameIndex: number;
}

export function findOutputFrameIndex(
  arrivedAtMilliseconds: number,
  startedAtMilliseconds: number,
  framesPerSecond: number,
): number;
export function readJpegSize(bytes: Buffer): FrameSize | null;
export function isSize(
  actualSize: FrameSize | null,
  wantedSize: FrameSize,
): boolean;
export function listFileForEachOutputFrame(keptFrames: KeptFrame[]): string[];
