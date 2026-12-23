import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DataSource, MigrationExecutor, type QueryRunner } from 'typeorm';
import {
  postgresConnectionOptions,
  readProcessEnvironment,
  type ReadSetting,
} from './app/common/postgres-connection';
import {
  EXIT_FAILURE,
  EXIT_MIGRATIONS_APPLIED_BUT_NOT_RECORDED,
  EXIT_MIGRATIONS_PENDING,
  EXIT_SUCCESS,
  EXIT_UNKNOWN_COMMAND,
} from './app/common/process-settings';
import { ENTITIES } from './app/entities';
import * as migrations from './migrations';

const MIGRATIONS_TABLE = 'migrations';
// Set by the package's units; with none, as in a container, nothing is recorded.
const APPLIED_MIGRATIONS_FILE_SETTING = 'APPLIED_MIGRATIONS_FILE';

type MigrationCommand = (
  source: DataSource,
  appliedMigrationsFile: string | undefined,
) => Promise<number>;

const MIGRATION_COMMANDS = new Map<string, MigrationCommand>([
  ['show', showMigrations],
  ['run', runPendingMigrations],
  ['revert', revertLastMigration],
  ['revert-applied', revertAppliedMigrations],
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
  const appliedMigrationsFile =
    readSetting(APPLIED_MIGRATIONS_FILE_SETTING)?.trim() || undefined;
  const source = await createMigrationDataSource(readSetting).initialize();
  try {
    return await migrationCommand(source, appliedMigrationsFile);
  } finally {
    await source.destroy();
  }
}

async function showMigrations(source: DataSource): Promise<number> {
  const pending = await new MigrationExecutor(source).getPendingMigrations();
  for (const migration of pending) {
    console.log(`Pending ${migration.name}`);
  }
  return pending.length > 0 ? EXIT_MIGRATIONS_PENDING : EXIT_SUCCESS;
}

// One transaction, so a migration that fails halfway down the list leaves none of them applied.
async function runPendingMigrations(
  source: DataSource,
  appliedMigrationsFile: string | undefined,
): Promise<number> {
  // Read before migrating, so an unreadable record stops the run before it changes anything.
  const appliedBefore = readAppliedMigrations(appliedMigrationsFile);
  const applied = await source.runMigrations({ transaction: 'all' });
  const appliedNames = applied.map((migration) => migration.name);
  for (const name of appliedNames) {
    console.log(`Applied ${name}`);
  }
  if (appliedNames.length === 0 || !appliedMigrationsFile) {
    return EXIT_SUCCESS;
  }
  // A hand revert and a run apply a name again; listed twice, revert-applied would never match the database.
  try {
    writeAppliedMigrations(appliedMigrationsFile, [
      ...appliedBefore.filter((name) => !appliedNames.includes(name)),
      ...appliedNames,
    ]);
  } catch (writeError) {
    console.error(
      `Applied ${appliedNames.join(', ')}, but could not record them in ${appliedMigrationsFile} ` +
        `(${String(writeError)}), so revert-applied cannot undo them; revert by hand`,
    );
    return EXIT_MIGRATIONS_APPLIED_BUT_NOT_RECORDED;
  }
  return EXIT_SUCCESS;
}

async function revertLastMigration(source: DataSource): Promise<number> {
  await source.undoLastMigration({ transaction: 'each' });
  return EXIT_SUCCESS;
}

async function revertAppliedMigrations(
  source: DataSource,
  appliedMigrationsFile: string | undefined,
): Promise<number> {
  if (!appliedMigrationsFile) {
    console.error(
      `${APPLIED_MIGRATIONS_FILE_SETTING} is not set, so there is no record of what this release applied; revert by hand`,
    );
    return EXIT_FAILURE;
  }
  const newestFirst = readAppliedMigrations(appliedMigrationsFile).reverse();
  if (newestFirst.length === 0) {
    console.log(
      'This release applied no migrations, so there is nothing to revert.',
    );
    return EXIT_SUCCESS;
  }
  await requireNewestExecuted(source, newestFirst);
  await revertInOneTransaction(source, newestFirst);
  for (const name of newestFirst) {
    console.log(`Reverted ${name}`);
  }
  // The revert is committed either way, so a record that cannot be cleared is a warning, not a failure.
  try {
    writeAppliedMigrations(appliedMigrationsFile, []);
  } catch (writeError) {
    console.error(
      `Could not clear ${appliedMigrationsFile} (${String(writeError)}); do not run revert-applied for this release again`,
    );
  }
  return EXIT_SUCCESS;
}

// By insertion order, not timestamp: a branch merged late can apply an older timestamp after a newer one.
async function requireNewestExecuted(
  source: DataSource,
  newestFirst: string[],
): Promise<void> {
  const executed: { name: string }[] = await source.query(
    `SELECT "name" FROM "${MIGRATIONS_TABLE}" ORDER BY "id" DESC LIMIT $1`,
    [newestFirst.length],
  );
  const newestExecuted = executed.map((row) => row.name);
  if (newestExecuted.join() !== newestFirst.join()) {
    throw new Error(
      `This release applied ${newestFirst.join(', ')}, but the newest applied migrations are ` +
        `${newestExecuted.join(', ') || 'none'}; revert by hand`,
    );
  }
}

// Every down runs or none does, so a refusal never leaves the schema between releases.
async function revertInOneTransaction(
  source: DataSource,
  newestFirst: string[],
): Promise<void> {
  const queryRunner = source.createQueryRunner();
  await queryRunner.startTransaction();
  try {
    for (const name of newestFirst) {
      await revertOneMigration(source, queryRunner, name);
    }
    await queryRunner.commitTransaction();
  } catch (revertError) {
    await queryRunner.rollbackTransaction();
    throw revertError;
  } finally {
    await queryRunner.release();
  }
}

async function revertOneMigration(
  source: DataSource,
  queryRunner: QueryRunner,
  name: string,
): Promise<void> {
  const migration = source.migrations.find(
    (candidate) => candidate.name === name,
  );
  if (!migration) {
    throw new Error(`${name} is not in this build, so it cannot be reverted`);
  }
  await migration.down(queryRunner);
  await queryRunner.query(
    `DELETE FROM "${MIGRATIONS_TABLE}" WHERE "name" = $1`,
    [name],
  );
}

function readAppliedMigrations(
  appliedMigrationsFile: string | undefined,
): string[] {
  if (!appliedMigrationsFile || !existsSync(appliedMigrationsFile)) {
    return [];
  }
  return JSON.parse(readFileSync(appliedMigrationsFile, 'utf8')) as string[];
}

function writeAppliedMigrations(
  appliedMigrationsFile: string,
  names: string[],
): void {
  writeFileSync(appliedMigrationsFile, `${JSON.stringify(names, null, 2)}\n`);
}
