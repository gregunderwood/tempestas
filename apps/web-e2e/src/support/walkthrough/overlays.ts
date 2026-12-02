import { CAPTION_WIDEST_PIXELS } from '@tempestas/showcase/caption-placement.mjs';
import {
  CURSOR_HEIGHT_PIXELS,
  CURSOR_WIDTH_PIXELS,
} from '@tempestas/showcase/cursor-placement.mjs';
import { CURSOR_EASING } from '@tempestas/showcase/pacing.mjs';

export interface Point {
  x: number;
  y: number;
}

export interface Box extends Point {
  width: number;
  height: number;
}

export interface CursorMove {
  from: Point;
  to: Point;
  glideMilliseconds: number;
  hoverMilliseconds: number;
  isClicking: boolean;
}

export interface Disposable {
  dispose(): Promise<void>;
}

const INK = 'rgba(15, 21, 30, 0.9)';
const CAPTION_INK = 'rgba(15, 21, 30, 0.96)';
const ACCENT = '#f2b33d';
const FONT = `'Inter', 'Noto Sans', system-ui, sans-serif`;
const SPOTLIGHT_PADDING_PIXELS = 8;
const FADE_MILLISECONDS = 250;
const RIPPLE_MILLISECONDS = 450;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Shared by the caption and by measuring it, so the measured box is the box drawn.
export function describeCaptionBox(fontPixels: number): string {
  return [
    'box-sizing: border-box',
    'width: max-content',
    `max-width: ${CAPTION_WIDEST_PIXELS}px`,
    'padding: 14px 24px',
    'border-radius: 12px',
    `border-left: 4px solid ${ACCENT}`,
    `font: 500 ${fontPixels}px/1.4 ${FONT}`,
    'letter-spacing: 0.005em',
  ].join('; ');
}

export function renderCaption(
  text: string,
  fontPixels: number,
  box: Box,
  isEntering: boolean,
): string {
  const entrance = isEntering
    ? `animation: caption-in ${FADE_MILLISECONDS}ms ease-out;`
    : '';
  return `
<style>
  @keyframes caption-in { from { opacity: 0; } to { opacity: 1; } }
  .caption {
    ${describeCaptionBox(fontPixels)};
    position: fixed; left: ${box.x}px; top: ${box.y}px; width: ${box.width}px;
    background: ${CAPTION_INK}; color: #fff;
    backdrop-filter: blur(6px);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.28);
    ${entrance}
  }
</style>
<div class="caption">${escapeHtml(text)}</div>`;
}

// The page's own cursor animation is capped at 400 ms, too short for a long glide, so the walkthrough draws its own.
export function renderCursor(move: CursorMove): string {
  const rippleDelay = move.glideMilliseconds;
  return `
<style>
  @keyframes cursor-glide {
    from { transform: translate(${move.from.x}px, ${move.from.y}px); }
    to { transform: translate(${move.to.x}px, ${move.to.y}px); }
  }
  @keyframes cursor-ripple {
    from { opacity: 0.9; transform: translate(-50%, -50%) scale(0.3); }
    to { opacity: 0; transform: translate(-50%, -50%) scale(1); }
  }
  .cursor {
    position: fixed; left: 0; top: 0; width: 0; height: 0;
    transform: translate(${move.to.x}px, ${move.to.y}px);
    animation: cursor-glide ${move.glideMilliseconds}ms ${CURSOR_EASING} both;
  }
  .cursor svg { position: absolute; left: -2px; top: -1px; width: ${CURSOR_WIDTH_PIXELS}px; height: ${CURSOR_HEIGHT_PIXELS}px; filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.35)); }
  .ripple {
    position: absolute; left: 0; top: 0; width: 44px; height: 44px; border-radius: 50%;
    border: 3px solid ${ACCENT}; background: rgba(242, 179, 61, 0.18); opacity: 0;
    animation: cursor-ripple ${RIPPLE_MILLISECONDS}ms ease-out ${rippleDelay + move.hoverMilliseconds - RIPPLE_MILLISECONDS / 2}ms both;
  }
</style>
<div class="cursor">
  ${move.isClicking ? '<div class="ripple"></div>' : ''}
  <svg viewBox="0 0 12 18"><path d="M0 0 L0 15.8 L3.9 12.4 L6.6 18.6 L8.9 17.6 L6.2 11.4 L11.2 11.4 Z" fill="#111" stroke="#fff" stroke-width="1"/></svg>
</div>`;
}

export function renderSpotlight(box: Box): string {
  const padding = SPOTLIGHT_PADDING_PIXELS;
  return `
<style>
  @keyframes spotlight-in { from { opacity: 0; } to { opacity: 1; } }
  .spotlight {
    position: fixed;
    left: ${box.x - padding}px; top: ${box.y - padding}px;
    width: ${box.width + 2 * padding}px; height: ${box.height + 2 * padding}px;
    border-radius: 10px; outline: 3px solid ${ACCENT};
    box-shadow: 0 0 0 200vmax rgba(10, 14, 20, 0.42);
    animation: spotlight-in ${FADE_MILLISECONDS * 2}ms ease-out;
  }
</style>
<div class="spotlight"></div>`;
}

export function renderTimelapseBadgePage(label: string): string {
  return `
<!doctype html>
<style>
  html, body { margin: 0; background: transparent; }
  .badge {
    display: inline-block; padding: 10px 22px; border-radius: 999px;
    background: ${INK}; color: #fff; border: 2px solid ${ACCENT};
    font: 600 26px/1.3 ${FONT}; font-variant-numeric: tabular-nums;
  }
</style>
<span class="badge">${escapeHtml(label)}</span>`;
}
