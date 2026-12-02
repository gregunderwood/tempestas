import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const USAGE =
  'Usage: showcase-manifest.mjs merge <pr> <items.json>   add or replace the items, by id, in dist/showcase/<pr>/manifest.json';

export function mergeManifestItems(manifest, pullRequest, newItems) {
  const newIds = new Set(newItems.map((item) => item.id));
  const keptItems = (manifest?.items ?? []).filter(
    (item) => !newIds.has(item.id),
  );
  return { pullRequest, items: [...keptItems, ...newItems] };
}

export function manifestPath(pullRequest) {
  return join(
    REPOSITORY_ROOT,
    'dist',
    'showcase',
    String(pullRequest),
    'manifest.json',
  );
}

export function recordManifestItems(pullRequest, newItems) {
  const path = manifestPath(pullRequest);
  const manifest = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : null;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      mergeManifestItems(manifest, pullRequest, newItems),
      null,
      2,
    ) + '\n',
  );
  return path;
}

function main() {
  const [command, pullRequestArgument, itemsFile] = process.argv.slice(2);
  const pullRequest = Number(pullRequestArgument);
  if (command !== 'merge' || !Number.isInteger(pullRequest) || !itemsFile) {
    throw new Error(USAGE);
  }
  const newItems = JSON.parse(readFileSync(itemsFile, 'utf8'));
  console.log(`  ${recordManifestItems(pullRequest, newItems)}`);
}

function isRunAsScript() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
}

if (isRunAsScript()) {
  try {
    main();
  } catch (error) {
    console.error(`showcase-manifest: ${error.message}`);
    process.exit(1);
  }
}
