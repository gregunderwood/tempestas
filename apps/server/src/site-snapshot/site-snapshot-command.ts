import { createWriteStream, renameSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { parseArgs } from 'node:util';
import { DataSource } from 'typeorm';
import { SystemClock } from '../app/common/clock';
import {
  postgresConnectionOptions,
  readProcessEnvironment,
} from '../app/common/postgres-connection';
import { DEFAULT_HISTORY_DAYS, exportSiteSnapshot } from './site-snapshot';

const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

const USAGE = `Usage: site-snapshot-command --source-box <box> --output <file.jsonl.gz> [--server-version <version>] [--days <n>]

Reads the database named by DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD and
DATABASE_NAME in one read-only transaction, and writes a gzipped JSON Lines site snapshot.
Run it through tools/site-snapshot.sh, which restores a backup into a throwaway database first.`;

interface SnapshotArguments {
  sourceBox: string;
  output: string;
  serverVersion: string | null;
  historyDays: number;
}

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

function parseSnapshotArguments(
  commandLine: string[],
): SnapshotArguments | null {
  const { values } = parseArgs({
    args: commandLine,
    options: {
      'source-box': { type: 'string' },
      output: { type: 'string' },
      'server-version': { type: 'string' },
      days: { type: 'string', default: String(DEFAULT_HISTORY_DAYS) },
    },
  });
  const historyDays = Number(values.days);
  if (!values['source-box'] || !values.output || !isWholeDays(historyDays)) {
    return null;
  }
  return {
    sourceBox: values['source-box'],
    output: values.output,
    serverVersion: values['server-version'] ?? null,
    historyDays,
  };
}

function isWholeDays(days: number): boolean {
  return Number.isInteger(days) && days > 0;
}

// Written aside and renamed, so a snapshot cut short never looks like a finished one.
async function writeSnapshotFile(
  source: DataSource,
  { sourceBox, output, serverVersion, historyDays }: SnapshotArguments,
): Promise<void> {
  const partialFile = `${output}.partial`;
  const gzip = createGzip();
  const file = gzip.pipe(createWriteStream(partialFile, { mode: 0o600 }));
  try {
    const end = await exportSiteSnapshot(
      source,
      { sourceBox, serverVersion, historyDays, clock: new SystemClock() },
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
