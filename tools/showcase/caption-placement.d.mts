export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface CaptionSpot {
  name: string;
  box: Box;
}

export interface CaptionPlacement {
  text: string;
  captionBox: Box;
  subjectBox: Box | null;
}

export const CAPTION_EDGE_MARGIN_PIXELS: number;
export const CAPTION_WIDEST_PIXELS: number;
export function overlaps(first: Box, second: Box): boolean;
export function findCaptionBandPixels(fontPixels: number): number;
export function findSideWidth(
  viewport: Size,
  dialogBox: Box | null,
): number | null;
export function listCaptionSpots(
  viewport: Size,
  wideSize: Size,
  sideSize: Size | null,
  dialogBox: Box | null,
): CaptionSpot[];
export function chooseCaptionSpot(
  spots: CaptionSpot[],
  obstacles: Box[],
): CaptionSpot;
export function findCaptionsCoveringSubjects(
  placements: CaptionPlacement[],
): string[];
