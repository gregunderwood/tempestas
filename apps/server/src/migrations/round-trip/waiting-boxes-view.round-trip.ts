import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { postgresConnectionOptions } from '../../app/common/postgres-connection';
import * as migrations from '..';
import { RenameWaitingBoxesToWaitingMachines1798800000000 } from '..';
import { readDump } from './read-dump';
import { SUPERUSER, runAsSuperuser, runDocker } from './throwaway-postgres';

const throwawayPostgres = inject('throwawayPostgres');
const DATABASE = 'waiting_boxes_view';
const BACKUP_FILE = `/tmp/${DATABASE}.dump`;
const RELEASE_SCRIPT = join(__dirname, '../../../../../tools/lib/release.sh');
// Every ssh in the script answers with the backup's name, so no host is ever asked.
const PRINT_RESTORE_INSTRUCTIONS = `
  ssh() { echo "$BACKUP_FILE"; }
  source "$RELEASE_SCRIPT"
  print_restore_instructions host.invalid failing-release target-release 2>&1`;
const ALL_MIGRATIONS = Object.values(migrations);
const MIGRATIONS_BEFORE_THE_RENAME = ALL_MIGRATIONS.slice(
  0,
  ALL_MIGRATIONS.indexOf(RenameWaitingBoxesToWaitingMachines1798800000000),
);
const ADDED_AT = '2026-12-27T12:00:00Z';
const EXPIRES_AT = '2026-12-27T12:15:00Z';
const USED_AT = '2026-12-27T12:05:00Z';

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: DATABASE,
  };
  return settings[name];
}

async function withDatabase<Result>(
  migrationsToKnow: typeof ALL_MIGRATIONS,
  use: (source: DataSource) => Promise<Result>,
): Promise<Result> {
  const source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    migrations: migrationsToKnow,
  }).initialize();
  try {
    return await use(source);
  } finally {
    await source.destroy();
  }
}

const migrateThrough = (migrationsToApply: typeof ALL_MIGRATIONS) =>
  withDatabase(migrationsToApply, (source) =>
    source.runMigrations({ transaction: 'all' }),
  );

const query = <Row>(sql: string, parameters: unknown[] = []): Promise<Row[]> =>
  withDatabase([], (source) => source.query(sql, parameters));

const addWaitingMachine = (relation: string, name: string) =>
  query(
    `INSERT INTO "${relation}" ("id", "name", "kind", "code_hash", "created_at", "expires_at", "is_login_unsettled")
     VALUES (DEFAULT, $1, 'agent', $2, $3, $4, DEFAULT)
     RETURNING "id", "is_login_unsettled", "replaces_node"`,
    [name, `digest-of-${name}`, ADDED_AT, EXPIRES_AT],
  );

const listNamesIn = async (relation: string): Promise<string[]> =>
  (
    await query<{ name: string }>(
      `SELECT name FROM "${relation}" ORDER BY name`,
    )
  ).map((machine) => machine.name);

// What tempestas-backup.service writes.
const backUp = () =>
  runDocker(
    'exec',
    throwawayPostgres.containerId,
    'pg_dump',
    '--username',
    SUPERUSER,
    '--format=custom',
    `--file=${BACKUP_FILE}`,
    DATABASE,
  );

function readPrintedRestoreOptions(): string[] {
  const instructions = execFileSync(
    'bash',
    ['-c', PRINT_RESTORE_INSTRUCTIONS],
    {
      encoding: 'utf8',
      env: { ...process.env, BACKUP_FILE, RELEASE_SCRIPT },
    },
  );
  const printedOptions = new RegExp(`pg_restore (.+) ${BACKUP_FILE} &&`).exec(
    instructions,
  )?.[1];
  if (!printedOptions) {
    throw new Error(
      `release.sh printed no pg_restore command: ${instructions}`,
    );
  }
  return printedOptions.split(' ');
}

const restoreBackup = () =>
  runDocker(
    'exec',
    throwawayPostgres.containerId,
    'pg_restore',
    '--username',
    SUPERUSER,
    ...readPrintedRestoreOptions(),
    BACKUP_FILE,
  );

beforeEach(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  await migrateThrough(MIGRATIONS_BEFORE_THE_RENAME);
  await addWaitingMachine('waiting_boxes', 'bench-pi');
});

afterEach(() =>
  runAsSuperuser(
    throwawayPostgres.containerId,
    `DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`,
  ),
);

describe('the waiting_boxes view a server from before the rename uses', () => {
  beforeEach(() => migrateThrough(ALL_MIGRATIONS));

  it('shows the machine that was waiting when the table was renamed', async () => {
    expect(await listNamesIn('waiting_boxes')).toEqual(['bench-pi']);
  });

  it('adds, claims and removes a machine in the renamed table, with its defaults', async () => {
    expect(await addWaitingMachine('waiting_boxes', 'north-pi')).toEqual([
      expect.objectContaining({
        is_login_unsettled: false,
        replaces_node: false,
      }),
    ]);
    expect(await listNamesIn('waiting_machines')).toEqual([
      'bench-pi',
      'north-pi',
    ]);

    const claim = `UPDATE "waiting_boxes" SET "code_used_at" = $1
                    WHERE "name" = 'north-pi' AND "code_used_at" IS NULL RETURNING "id"`;
    const [claimed] = await query<unknown[]>(claim, [USED_AT]);
    const [claimedAgain] = await query<unknown[]>(claim, [USED_AT]);
    expect(claimed).toHaveLength(1);
    expect(claimedAgain).toEqual([]);

    await query(`DELETE FROM "waiting_boxes" WHERE "name" = 'north-pi'`);
    expect(await listNamesIn('waiting_machines')).toEqual(['bench-pi']);
  });

  it('still lets one machine of a name wait at a time', async () => {
    await expect(
      addWaitingMachine('waiting_boxes', 'bench-pi'),
    ).rejects.toThrow(/uq_waiting_machines_name/);
  });
});

describe('a backup restored as the rollback hint says', () => {
  it('brings back the waiting machine and the view', async () => {
    await migrateThrough(ALL_MIGRATIONS);
    backUp();
    await query('DELETE FROM waiting_machines');

    restoreBackup();

    expect(await listNamesIn('waiting_machines')).toEqual(['bench-pi']);
    expect(await listNamesIn('waiting_boxes')).toEqual(['bench-pi']);
  });

  it('replaces the renamed table with the one from before it, which migrates forward again', async () => {
    backUp();
    await migrateThrough(ALL_MIGRATIONS);

    restoreBackup();

    expect(await listNamesIn('waiting_boxes')).toEqual(['bench-pi']);
    await migrateThrough(ALL_MIGRATIONS);
    expect(await listNamesIn('waiting_machines')).toEqual(['bench-pi']);
  });

  it('refuses, and changes nothing, while a session has the database open', async () => {
    await migrateThrough(ALL_MIGRATIONS);
    backUp();
    await query('DELETE FROM waiting_machines');
    await addWaitingMachine('waiting_machines', 'added-since-the-backup');
    const databaseBefore = readDump(DATABASE);

    await withDatabase([], async () => {
      expect(restoreBackup).toThrow(/is being accessed by other users/);
    });

    expect(await listNamesIn('waiting_machines')).toEqual([
      'added-since-the-backup',
    ]);
    expect(readDump(DATABASE)).toBe(databaseBefore);
  });
});
