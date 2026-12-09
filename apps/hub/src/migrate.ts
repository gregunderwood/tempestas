import { DataSource } from 'typeorm';
import {
  postgresConnectionOptions,
  readProcessEnvironment,
  type ReadSetting,
} from './app/common/postgres-connection';
import { ENTITIES } from './app/entities';
import * as migrations from './migrations';

const EXIT_SUCCESS = 0;
const EXIT_UNKNOWN_COMMAND = 2;
// The same status the server's `show` uses, so one deploy script reads both.
export const EXIT_MIGRATIONS_PENDING = 3;

type MigrationCommand = (source: DataSource) => Promise<number>;

const MIGRATION_COMMANDS = new Map<string, MigrationCommand>([
  ['show', showMigrations],
  ['run', runPendingMigrations],
  ['revert', revertLastMigration],
]);

// Migrations listed rather than globbed: a webpack bundle has no directory to scan.
export function createMigrationDataSource(
  readSetting: ReadSetting = readProcessEnvironment,
): DataSource {
  return new DataSource({
    ...postgresConnectionOptions(readSetting),
    logging: ['error', 'schema'],
    entities: ENTITIES,
    migrations: Object.values(migrations),
  });
}

export async function runMigrationCommand(
  command: string,
  readSetting: ReadSetting = readProcessEnvironment,
): Promise<number> {
  const migrationCommand = MIGRATION_COMMANDS.get(command);
  if (!migrationCommand) {
    console.error(
      `Unknown migration command "${command}"; use ${[...MIGRATION_COMMANDS.keys()].join(', ')}`,
    );
    return EXIT_UNKNOWN_COMMAND;
  }
  const source = await createMigrationDataSource(readSetting).initialize();
  try {
    return await migrationCommand(source);
  } finally {
    await source.destroy();
  }
}

async function showMigrations(source: DataSource): Promise<number> {
  const hasPendingMigrations = await source.showMigrations();
  return hasPendingMigrations ? EXIT_MIGRATIONS_PENDING : EXIT_SUCCESS;
}

async function runPendingMigrations(source: DataSource): Promise<number> {
  await source.runMigrations({ transaction: 'each' });
  return EXIT_SUCCESS;
}

async function revertLastMigration(source: DataSource): Promise<number> {
  await source.undoLastMigration({ transaction: 'each' });
  return EXIT_SUCCESS;
}
