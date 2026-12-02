import type { Box, Size } from './caption-placement.mjs';

export interface Point {
  x: number;
  y: number;
}

export const CURSOR_WIDTH_PIXELS: number;
export const CURSOR_HEIGHT_PIXELS: number;
export function isCursorOver(point: Point, box: Box): boolean;
export function findRestingPoint(
  box: Box,
  viewport: Size,
  headerPixels: number,
): Point;
