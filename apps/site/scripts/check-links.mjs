import { findBrokenLinks } from './broken-links.mjs';

const [siteFolder] = process.argv.slice(2);
const brokenLinks = findBrokenLinks(siteFolder);

brokenLinks.forEach(({ page, link }) =>
  console.error(`${page} links to ${link}, which the site does not have.`),
);
if (brokenLinks.length > 0) process.exit(1);
console.log('Every internal link resolves.');
