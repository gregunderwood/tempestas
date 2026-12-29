import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const LINK_PATTERN = /\s(?:href|src)="([^"]*)"/g;
const ID_PATTERN = /\sid="([^"]*)"/g;
const SOURCE_SET_PATTERN = /\ssrcset="([^"]*)"/g;
const CANONICAL_TAG_PATTERN = /<link rel="canonical"[^>]*>/g;
const SITE_ORIGIN = 'https://tempestas.ca';

export function findBrokenLinks(siteFolder) {
  const pages = listPages(siteFolder);
  if (pages.length === 0) throw new Error(`${siteFolder} holds no pages.`);
  return pages.flatMap((page) =>
    listInternalLinks(siteFolder, page)
      .filter((link) => !doesLinkResolve(siteFolder, link.address))
      .map((link) => ({ page: relative(siteFolder, page), link: link.text })),
  );
}

function listPages(siteFolder) {
  return readdirSync(siteFolder, { recursive: true })
    .filter((path) => path.endsWith('.html'))
    .map((path) => join(siteFolder, path));
}

function listInternalLinks(siteFolder, page) {
  const pageAddress = new URL(
    relative(siteFolder, page).replace(/index\.html$/, ''),
    `${SITE_ORIGIN}/`,
  );
  return listLinkTexts(
    readFileSync(page, 'utf8').replaceAll(CANONICAL_TAG_PATTERN, ''),
  )
    .map((text) => ({ text, address: new URL(text, pageAddress) }))
    .filter((link) => link.address.origin === SITE_ORIGIN);
}

function listLinkTexts(html) {
  const links = [...html.matchAll(LINK_PATTERN)].map(([, text]) => text);
  const imageCandidates = [...html.matchAll(SOURCE_SET_PATTERN)]
    .flatMap(([, sourceSet]) => sourceSet.split(','))
    .map((candidate) => candidate.trim().split(/\s+/)[0]);
  return [...links, ...imageCandidates];
}

function doesLinkResolve(siteFolder, address) {
  const file = findServedFile(siteFolder, decodeURIComponent(address.pathname));
  if (!file) return false;
  const anchor = decodeURIComponent(address.hash.slice(1));
  return !anchor || !file.endsWith('.html') || listIds(file).includes(anchor);
}

function findServedFile(siteFolder, pathname) {
  const path = join(siteFolder, pathname);
  return [path, join(path, 'index.html'), `${path}.html`].find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
  );
}

function listIds(file) {
  return [...readFileSync(file, 'utf8').matchAll(ID_PATTERN)].map(
    ([, id]) => id,
  );
}
