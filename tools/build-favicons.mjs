#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

import {
  drawFaviconMark,
  FAVICON_PALETTES,
  ROUNDED_TILE_CORNER_RADIUS,
  SQUARE_TILE_CORNER_RADIUS,
} from './lib/favicon-mark.mjs';
import { packPngImagesIntoIco } from './lib/ico-file.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ICO_SIZES = [16, 32, 48];
const APPLE_TOUCH_ICON_SIZE = 180;

const browser = await chromium.launch();
try {
  for (const [appName, palette] of Object.entries(FAVICON_PALETTES)) {
    await writeAppIcons(appName, palette);
  }
} finally {
  await browser.close();
}

async function writeAppIcons(appName, palette) {
  const markSvg = drawFaviconMark(palette, ROUNDED_TILE_CORNER_RADIUS);
  // iOS rounds a home-screen icon itself and paints any transparent corner black.
  const homeScreenSvg = drawFaviconMark(palette, SQUARE_TILE_CORNER_RADIUS);
  const publicDir = join(REPOSITORY_ROOT, 'apps', appName, 'public');
  const icoImages = await Promise.all(
    ICO_SIZES.map(async (size) => ({
      size,
      bytes: await renderMarkAsPng(markSvg, size),
    })),
  );
  await writeFile(join(publicDir, 'favicon.svg'), markSvg);
  await writeFile(
    join(publicDir, 'favicon.ico'),
    packPngImagesIntoIco(icoImages),
  );
  await writeFile(
    join(publicDir, 'apple-touch-icon.png'),
    await renderMarkAsPng(homeScreenSvg, APPLE_TOUCH_ICON_SIZE),
  );
}

async function renderMarkAsPng(markSvg, size) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
  });
  try {
    await page.setContent(
      `<style>html, body { margin: 0; background: transparent; } svg { display: block; }</style>${markSvg}`,
    );
    return await page.screenshot({ omitBackground: true });
  } finally {
    await page.close();
  }
}
