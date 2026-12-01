import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { SiteSnapshotLine } from './site-snapshot';

const GZIP_SUFFIX = '.gz';

export async function* readSnapshotLines(
  path: string,
): AsyncGenerator<SiteSnapshotLine> {
  const file = createReadStream(path);
  const text: Readable = path.endsWith(GZIP_SUFFIX)
    ? file.pipe(createGunzip())
    : file;
  for await (const line of createInterface({
    input: text,
    crlfDelay: Infinity,
  })) {
    if (line.trim()) {
      yield JSON.parse(line) as SiteSnapshotLine;
    }
  }
}
