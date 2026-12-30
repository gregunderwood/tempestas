import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findBrokenLinks } from './broken-links.mjs';

describe('findBrokenLinks', () => {
  let siteFolder: string;

  beforeEach(() => {
    siteFolder = mkdtempSync(join(tmpdir(), 'site-links-'));
    mkdirSync(join(siteFolder, 'how-to'));
    writeFileSync(
      join(siteFolder, 'how-to', 'index.html'),
      '<h2 id="start">Start</h2>',
    );
  });

  afterEach(() => rmSync(siteFolder, { recursive: true }));

  function writeHome(html: string): void {
    writeFileSync(join(siteFolder, 'index.html'), html);
  }

  it('accepts pages, anchors on them and other sites', () => {
    writeHome(
      '<a href="/how-to/">a</a><a href="how-to/#start">b</a><a href="https://example.com/x">c</a>',
    );
    expect(findBrokenLinks(siteFolder)).toEqual([]);
  });

  it.each([
    '/install/',
    '/how-to/#finish',
    '/dashboard.png',
    'https://tempestas.ca/install/',
  ])('names the page that links to %s', (link) => {
    writeHome(`<a href="${link}">a</a>`);
    expect(findBrokenLinks(siteFolder)).toEqual([{ page: 'index.html', link }]);
  });

  it('names a missing image in a srcset', () => {
    writeHome('<img srcset="/how-to/ 640w, /missing.webp 1200w">');
    expect(findBrokenLinks(siteFolder)).toEqual([
      { page: 'index.html', link: '/missing.webp' },
    ]);
  });

  it('passes over the address a page calls its own', () => {
    writeHome('<link rel="canonical" href="https://tempestas.ca/404/">');
    expect(findBrokenLinks(siteFolder)).toEqual([]);
  });

  it('refuses a folder with no pages', () => {
    rmSync(join(siteFolder, 'how-to'), { recursive: true });
    expect(() => findBrokenLinks(siteFolder)).toThrow('holds no pages');
  });
});
