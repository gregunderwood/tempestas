export interface RecordedTimelapse {
  fromMilliseconds: number;
  toMilliseconds: number;
  speed: number;
}

export interface RecordedChapter {
  title: string;
  description: string;
  atMilliseconds: number;
}

export interface RecordedCaption {
  text: string;
  fromMilliseconds: number;
  toMilliseconds: number;
}

export interface Chapter {
  title: string;
  description: string;
  seconds: number;
}

export function toOutputMilliseconds(
  realMilliseconds: number,
  timelapses: RecordedTimelapse[],
): number;
export function buildChapters(
  chapters: RecordedChapter[],
  timelapses: RecordedTimelapse[],
): Chapter[];
export function formatVttTimestamp(milliseconds: number): string;
export function renderCaptionsVtt(
  captions: RecordedCaption[],
  timelapses: RecordedTimelapse[],
): string;
export function listPosterSeconds(
  chapters: { seconds: number }[],
  cardSeconds: number,
  durationSeconds: number,
): number[];
export function buildTimelapseFilter(
  timelapses: RecordedTimelapse[],
  durationMilliseconds: number,
  framesPerSecond: number,
): string;
