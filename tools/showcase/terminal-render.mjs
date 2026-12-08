// Draws a recorded terminal session frame by frame in Chrome and encodes it with the reel's frame size, rate and H.264 settings.
// Usage: node tools/showcase/terminal-render.mjs <session folder>, from tools/showcase/terminal.sh

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { escapeHtml } from './deck.mjs';
import { SESSION_FILES, roundToMilliseconds } from './terminal-session.mjs';
import { ANSI_COLOURS, TerminalScreen } from './terminal-screen.mjs';
import {
  FRAMES_PER_SECOND,
  FRAME_SIZE,
  H264_OPTIONS,
  readFfmpegPath,
} from './video-encoding.mjs';

export const FRAME_STEP_SECONDS = 0.1;
export const LAST_FRAME_HOLD_SECONDS = 3;

const FRAMES_FOLDER = 'frames';
const FRAME_LIST_FILE = 'frames.txt';
const BACKGROUND = ANSI_COLOURS[0];
const FOREGROUND = ANSI_COLOURS[7];
const FONT_SIZE_PIXELS = 28;
const LINE_HEIGHT_PIXELS = 34;
const DIM_OPACITY = 0.6;

// Events close together share a frame, and a frame that looks like the one before is not drawn again.
export function planFrames(session) {
  const screen = new TerminalScreen({
    columns: session.columns,
    rows: session.rows,
  });
  const frames = [];
  for (const group of groupEventsByFrame(session.events)) {
    for (const event of group.events) {
      if (event.type === 'o') screen.write(event.text);
    }
    const rows = screen.readStyledRows();
    if (frames.length > 0 && isSameScreen(frames.at(-1).rows, rows)) continue;
    frames.push({ seconds: group.seconds, rows });
  }
  return frames.map((frame, index) => ({
    ...frame,
    duration: describeFrameDuration(frames, index),
  }));
}

function groupEventsByFrame(events) {
  const groups = [];
  for (const event of events) {
    const seconds = roundToFrameStep(event.seconds);
    if (groups.at(-1)?.seconds === seconds) groups.at(-1).events.push(event);
    else groups.push({ seconds, events: [event] });
  }
  return groups;
}

function roundToFrameStep(seconds) {
  return roundToMilliseconds(
    Math.floor(seconds / FRAME_STEP_SECONDS) * FRAME_STEP_SECONDS,
  );
}

function describeFrameDuration(frames, index) {
  const next = frames[index + 1];
  if (!next) return LAST_FRAME_HOLD_SECONDS;
  return roundToMilliseconds(next.seconds - frames[index].seconds);
}

function isSameScreen(rows, otherRows) {
  return JSON.stringify(rows) === JSON.stringify(otherRows);
}

export function renderFrameHtml(rows) {
  const lines = rows.map((runs) => runs.map(renderRun).join('')).join('\n');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
html, body { margin: 0; width: ${FRAME_SIZE.width}px; height: ${FRAME_SIZE.height}px; background: ${BACKGROUND}; }
body { display: flex; align-items: center; justify-content: center; }
pre { margin: 0; color: ${FOREGROUND}; font-family: 'JetBrains Mono', 'DejaVu Sans Mono', 'Courier New', monospace; font-size: ${FONT_SIZE_PIXELS}px; line-height: ${LINE_HEIGHT_PIXELS}px; white-space: pre; }
</style></head><body><pre>${lines}</pre></body></html>`;
}

function renderRun(run) {
  const css = describeRunStyle(run.style);
  const text = escapeHtml(run.text);
  return css ? `<span style="${css}">${text}</span>` : text;
}

export function describeRunStyle(style) {
  const [foreground, background] = style.isInverse
    ? [style.background ?? BACKGROUND, style.foreground ?? FOREGROUND]
    : [style.foreground, style.background];
  return [
    foreground ? `color:${foreground}` : '',
    background ? `background:${background}` : '',
    style.isBold ? 'font-weight:700' : '',
    style.isDim ? `opacity:${DIM_OPACITY}` : '',
    style.isItalic ? 'font-style:italic' : '',
    style.isUnderline ? 'text-decoration:underline' : '',
  ]
    .filter(Boolean)
    .join(';');
}

// The concat demuxer needs the last picture named twice for its duration to count.
export function buildFrameList(frames, frameFile) {
  const entries = frames.flatMap((frame, index) => [
    `file '${frameFile(index)}'`,
    `duration ${frame.duration}`,
  ]);
  return [...entries, `file '${frameFile(frames.length - 1)}'`, ''].join('\n');
}

async function drawFrames(frames, framesDir) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: FRAME_SIZE });
    for (const [index, frame] of frames.entries()) {
      await page.setContent(renderFrameHtml(frame.rows));
      await page.screenshot({
        path: join(framesDir, describeFrameFile(index)),
      });
    }
  } finally {
    await browser.close();
  }
}

function describeFrameFile(index) {
  return `${String(index + 1).padStart(5, '0')}.png`;
}

function encodeVideo(framesDir, output) {
  execFileSync(
    readFfmpegPath(),
    [
      '-v',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      join(framesDir, FRAME_LIST_FILE),
      '-vf',
      `fps=${FRAMES_PER_SECOND},format=yuv420p`,
      ...H264_OPTIONS,
      output,
    ],
    { stdio: 'inherit' },
  );
}

async function renderSession(sessionDir) {
  const session = JSON.parse(
    readFileSync(join(sessionDir, SESSION_FILES.data), 'utf8'),
  );
  const frames = planFrames(session);
  const framesDir = join(sessionDir, FRAMES_FOLDER);
  mkdirSync(framesDir, { recursive: true });
  await drawFrames(frames, framesDir);
  writeFileSync(
    join(framesDir, FRAME_LIST_FILE),
    buildFrameList(frames, (index) =>
      join(framesDir, describeFrameFile(index)),
    ),
  );
  encodeVideo(framesDir, join(sessionDir, SESSION_FILES.mp4));
  copyFileSync(
    join(framesDir, describeFrameFile(frames.length - 1)),
    join(sessionDir, SESSION_FILES.poster),
  );
  console.log(`  ${frames.length} frames drawn, ${session.seconds} s recorded`);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  const [sessionDir] = process.argv.slice(2);
  if (!sessionDir) {
    console.error('Usage: terminal-render.mjs <session folder>');
    process.exit(2);
  }
  renderSession(sessionDir).catch((error) => {
    console.error(`terminal: ${error.message}`);
    process.exit(1);
  });
}
