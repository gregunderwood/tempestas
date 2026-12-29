import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const LINK_PATTERN = /\s(?:href|src)="([^"]*)"/g;
const ID_PATTERN = /\sid="([^"]*)"/g;
const PLACEHOLDER_ORIGIN = 'https://built-site.invalid';

export function findBrokenLinks(siteFolder) {
  return listPages(siteFolder).flatMap((page) =>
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
    `${PLACEHOLDER_ORIGIN}/`,
  );
  return [...readFileSync(page, 'utf8').matchAll(LINK_PATTERN)]
    .map(([, text]) => ({ text, address: new URL(text, pageAddress) }))
    .filter((link) => link.address.origin === PLACEHOLDER_ORIGIN);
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
