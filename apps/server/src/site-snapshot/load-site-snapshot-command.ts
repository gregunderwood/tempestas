import { parseArgs } from 'node:util';
import { isEnvironmentName, isVirtualEnvironment } from '@tempestas/domain';
import { type Clock, SystemClock } from '../app/common/clock';
import {
  CLOCK_URL_SETTING,
  createEnvironmentClock,
} from '../app/common/environment-clock';
import { ENVIRONMENT_SETTING } from '../app/common/environment-setting';
import { readProcessEnvironment } from '../app/common/postgres-connection';
import { SnapshotLoadRefused, loadSiteSnapshot } from './load-site-snapshot';
import { readSnapshotLines } from './snapshot-lines';

const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const EXIT_REFUSED = 3;

const USAGE = `Usage: load-site-snapshot-command --snapshot <file.jsonl.gz>

Loads a site snapshot into the fresh database named by DATABASE_HOST, DATABASE_PORT, DATABASE_USER,
DATABASE_PASSWORD and DATABASE_NAME, migrating it forward to this checkout. Refuses unless
TEMPESTAS_ENVIRONMENT names a virtual environment. Run it through tools/sandbox/up.sh --from.`;

function readSnapshotPath(commandLine: string[]): string | null {
  try {
    return (
      parseArgs({
        args: commandLine,
        options: { snapshot: { type: 'string' } },
      }).values.snapshot ?? null
    );
  } catch {
    return null;
  }
}

// History must end at the world's now, or a sandbox started at START shows a gap or a future.
async function readThisEnvironmentsClock(
  configuredEnvironment: string | undefined,
): Promise<Clock> {
  const environment = configuredEnvironment?.trim();
  const isVirtual =
    isEnvironmentName(environment) && isVirtualEnvironment(environment);
  if (!isVirtual) {
    return new SystemClock();
  }
  return createEnvironmentClock(
    environment,
    readProcessEnvironment(CLOCK_URL_SETTING),
  );
}

async function main(): Promise<number> {
  const snapshotPath = readSnapshotPath(process.argv.slice(2));
  if (!snapshotPath) {
    console.error(USAGE);
    return EXIT_USAGE;
  }
  try {
    const environment = readProcessEnvironment(ENVIRONMENT_SETTING);
    const result = await loadSiteSnapshot(readSnapshotLines(snapshotPath), {
      environment,
      readSetting: readProcessEnvironment,
      clock: await readThisEnvironmentsClock(environment),
    });
    console.log(
      `Loaded ${result.header.sourceController}'s snapshot, ${JSON.stringify(result.rowCounts)}, ` +
        `shifted ${Math.round(result.shiftedByMs / 1000)} s to now, ` +
        `then migrated forward: ${result.migratedForward.join(', ') || 'nothing pending'}`,
    );
    return EXIT_SUCCESS;
  } catch (loadError) {
    if (loadError instanceof SnapshotLoadRefused) {
      console.error(`Refused: ${loadError.message}`);
      return EXIT_REFUSED;
    }
    throw loadError;
  }
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    console.error(`Loading the snapshot failed: ${String(error)}`);
    process.exit(EXIT_FAILURE);
  });
