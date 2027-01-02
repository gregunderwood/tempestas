import { createWriteStream, renameSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { DataSource } from 'typeorm';
import { SystemClock } from '../app/common/clock';
import {
  postgresConnectionOptions,
  readProcessEnvironment,
} from '../app/common/postgres-connection';
import { exportSiteSnapshot } from './site-snapshot';
import {
  SnapshotArguments,
  parseSnapshotArguments,
} from './snapshot-arguments';

const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const EXIT_INTERRUPTED = 130;

const USAGE = `Usage: site-snapshot-command --source-controller <controller> --output <file.jsonl.gz> [--server-version <version>] [--days <n>]

Reads the database named by DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD and
DATABASE_NAME in one read-only transaction, and writes a gzipped JSON Lines site snapshot.
Run it through tools/site-snapshot.sh, which restores a backup into a throwaway database first.`;

async function main(): Promise<number> {
  const snapshotArguments = parseSnapshotArguments(process.argv.slice(2));
  if (!snapshotArguments) {
    console.error(USAGE);
    return EXIT_USAGE;
  }
  const source = await new DataSource(
    postgresConnectionOptions(readProcessEnvironment),
  ).initialize();
  try {
    await writeSnapshotFile(source, snapshotArguments);
    return EXIT_SUCCESS;
  } finally {
    await source.destroy();
  }
}

// Written aside and renamed, so a snapshot cut short never looks like a finished one.
async function writeSnapshotFile(
  source: DataSource,
  { sourceController, output, serverVersion, historyDays }: SnapshotArguments,
): Promise<void> {
  const partialFile = `${output}.partial`;
  const gzip = createGzip();
  const file = gzip.pipe(createWriteStream(partialFile, { mode: 0o600 }));
  const removePartialAndExit = () => {
    rmSync(partialFile, { force: true });
    process.exit(EXIT_INTERRUPTED);
  };
  process.once('SIGINT', removePartialAndExit);
  try {
    const end = await exportSiteSnapshot(
      source,
      {
        sourceController,
        serverVersion,
        historyDays,
        clock: new SystemClock(),
      },
      (lines) => writeWithBackpressure(gzip, `${lines.join('\n')}\n`),
    );
    gzip.end();
    await finished(file);
    renameSync(partialFile, output);
    console.log(`Snapshot written: ${output} ${JSON.stringify(end)}`);
  } catch (exportError) {
    gzip.destroy();
    rmSync(partialFile, { force: true });
    throw exportError;
  } finally {
    process.off('SIGINT', removePartialAndExit);
  }
}

async function writeWithBackpressure(
  gzip: NodeJS.WritableStream,
  text: string,
): Promise<void> {
  if (!gzip.write(text)) {
    await once(gzip, 'drain');
  }
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    console.error(`Snapshot failed: ${String(error)}`);
    process.exit(EXIT_FAILURE);
  });
