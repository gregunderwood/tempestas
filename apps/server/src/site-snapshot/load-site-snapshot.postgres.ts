import { join } from 'node:path';
import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../app/common/clock';
import { postgresConnectionOptions } from '../app/common/postgres-connection';
import { runAsSuperuser } from '../migrations/round-trip/throwaway-postgres';
import {
  ALL_MIGRATIONS,
  ROWS_PER_INSERT,
  SnapshotLoadRefused,
  loadSiteSnapshot,
  type FormatOneHeader,
  type SiteSnapshotLoadResult,
} from './load-site-snapshot';
import {
  exportSiteSnapshot,
  type SiteSnapshotEnd,
  type SiteSnapshotHeader,
  type SiteSnapshotLine,
  type SiteSnapshotRow,
} from './site-snapshot';
import { readSnapshotLines } from './snapshot-lines';

const throwawayPostgres = inject('throwawayPostgres');
const SAMPLE_SNAPSHOT = join(
  __dirname,
  '../../../../tools/sandbox/sample-site.jsonl.gz',
);
const LOADED_AT = new Date('2026-12-01T09:30:00.000Z');
const SAMPLE_HISTORY_TO = new Date('2026-11-28T20:00:00Z');
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const OLDER_SCHEMA_MIGRATION = 'AddNodeUpdates1795546658688';
const MIGRATION_AFTER_THE_OLDER_SCHEMA = 'AddStaleSensorPeriods1795905221325';
const VIRTUAL_ENVIRONMENT = 'sandbox';
const MIGRATIONS_PER_RELEASE = 3;

let databaseCount = 0;

function createFreshDatabase(): string {
  databaseCount += 1;
  const database = `snapshot_load_${databaseCount}`;
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${database} OWNER ${throwawayPostgres.username}`,
  );
  return database;
}

function settingsFor(database: string) {
  return (name: string): string | undefined =>
    ({
      DATABASE_HOST: '127.0.0.1',
      DATABASE_PORT: String(throwawayPostgres.port),
      DATABASE_USER: throwawayPostgres.username,
      DATABASE_PASSWORD: throwawayPostgres.password,
      DATABASE_NAME: database,
    })[name];
}

async function load(
  database: string,
  lines: AsyncIterable<SiteSnapshotLine> = readSnapshotLines(SAMPLE_SNAPSHOT),
  environment = VIRTUAL_ENVIRONMENT,
): Promise<SiteSnapshotLoadResult> {
  return loadSiteSnapshot(lines, {
    environment,
    readSetting: settingsFor(database),
    clock: new FixedClock(LOADED_AT),
  });
}

async function query<Row>(database: string, sql: string): Promise<Row[]> {
  const source = await new DataSource(
    postgresConnectionOptions(settingsFor(database)),
  ).initialize();
  try {
    return await source.query(sql);
  } finally {
    await source.destroy();
  }
}

async function* withLinesChanged(
  change: (line: SiteSnapshotLine) => SiteSnapshotLine[],
): AsyncGenerator<SiteSnapshotLine> {
  for await (const line of readSnapshotLines(SAMPLE_SNAPSHOT)) {
    yield* change(line);
  }
}

function withHeaderChanged(
  change: (header: SiteSnapshotHeader) => SiteSnapshotHeader,
): AsyncGenerator<SiteSnapshotLine> {
  return withLinesChanged((line) => [
    line.kind === 'header' ? change(line) : line,
  ]);
}

function withRowsChanged(
  table: string,
  change: (row: SiteSnapshotRow) => SiteSnapshotRow,
): AsyncGenerator<SiteSnapshotLine> {
  return withLinesChanged((line) => [
    line.kind === 'row' && line.table === table ? change(line) : line,
  ]);
}

function withEndChanged(
  change: (end: SiteSnapshotEnd) => SiteSnapshotLine[],
): AsyncGenerator<SiteSnapshotLine> {
  return withLinesChanged((line) =>
    line.kind === 'end' ? change(line) : [line],
  );
}

function withHeaderRepeatedBeforeEnd(): AsyncGenerator<SiteSnapshotLine> {
  let header: SiteSnapshotLine | undefined;
  return withLinesChanged((line) => {
    header ??= line;
    return line.kind === 'end' ? [header, line] : [line];
  });
}

async function withSource<Result>(
  database: string,
  migrationCount: number,
  use: (source: DataSource) => Promise<Result>,
): Promise<Result> {
  const source = await new DataSource({
    ...postgresConnectionOptions(settingsFor(database)),
    migrations: ALL_MIGRATIONS.slice(0, migrationCount),
  }).initialize();
  try {
    return await use(source);
  } finally {
    await source.destroy();
  }
}

async function upgradeReleaseByRelease(database: string): Promise<void> {
  for (
    let shipped = MIGRATIONS_PER_RELEASE;
    shipped < ALL_MIGRATIONS.length + MIGRATIONS_PER_RELEASE;
    shipped += MIGRATIONS_PER_RELEASE
  ) {
    await withSource(database, shipped, (source) =>
      source.runMigrations({ transaction: 'all' }),
    );
  }
}

async function takeSnapshotOfOneReading(
  database: string,
): Promise<SiteSnapshotLine[]> {
  const writtenLines: string[] = [];
  await withSource(database, ALL_MIGRATIONS.length, async (source) => {
    await source.query(
      `WITH node AS (
         INSERT INTO nodes (slug, display_name, status, capabilities)
         VALUES ('upgraded', 'Upgraded', 'admitted', '{"pins": []}') RETURNING id)
       INSERT INTO sensor_readings (node_id, sensor_id, temperature)
       SELECT id, 'entrance', 21.5 FROM node`,
    );
    await exportSiteSnapshot(
      source,
      {
        sourceController: 'upgraded',
        serverVersion: null,
        historyDays: 14,
        clock: new FixedClock(LOADED_AT),
        rowsPerPage: ROWS_PER_INSERT,
      },
      async (pageLines) => {
        writtenLines.push(...pageLines);
      },
    );
  });
  return writtenLines.map((line) => JSON.parse(line) as SiteSnapshotLine);
}

async function* streamLines(
  lines: SiteSnapshotLine[],
): AsyncGenerator<SiteSnapshotLine> {
  yield* lines;
}

async function countReadingsLeft(database: string): Promise<number> {
  const [{ count }] = await query<{ count: string }>(
    database,
    'SELECT count(*) FROM sensor_readings',
  );
  return Number(count);
}

describe('loadSiteSnapshot on Postgres', () => {
  it('loads every row of the sample site into a fresh database', async () => {
    const database = createFreshDatabase();

    const result = await load(database);

    const [counts] = await query<Record<string, string>>(
      database,
      `SELECT (SELECT count(*) FROM zones) AS zones, (SELECT count(*) FROM nodes) AS nodes,
              (SELECT count(*) FROM devices) AS devices,
              (SELECT count(*) FROM sensor_readings) AS sensor_readings,
              (SELECT count(*) FROM pin_transitions) AS pin_transitions`,
    );
    expect(
      Object.fromEntries(
        Object.entries(counts).map(([table, count]) => [table, Number(count)]),
      ),
    ).toEqual(result.rowCounts);
    expect(result.rowCounts['sensor_readings']).toBeGreaterThan(0);
  });

  it('loads a file in the first format as completely', async () => {
    const formatOneSample = withHeaderChanged(
      ({ sourceController, ...header }) => {
        const formatOneHeader: FormatOneHeader = {
          ...header,
          schemaVersion: 1,
          sourceBox: sourceController,
        };
        return formatOneHeader as unknown as SiteSnapshotHeader;
      },
    );

    const result = await load(createFreshDatabase(), formatOneSample);

    expect(result.header.sourceController).toBe('sample-site');
    expect(result.rowCounts).toEqual(
      (await load(createFreshDatabase())).rowCounts,
    );
  });

  it('keeps nodes admitted, so no hello has to be caught, but offline until their agents speak', async () => {
    const database = createFreshDatabase();
    await load(database);

    const nodes = await query<{ status: string; online: boolean }>(
      database,
      'SELECT status, online FROM nodes',
    );

    expect(nodes.every((node) => node.status === 'admitted')).toBe(true);
    expect(nodes.every((node) => !node.online)).toBe(true);
  });

  it('moves the history so its newest reading is now and its window the last 14 days', async () => {
    const database = createFreshDatabase();

    const result = await load(database);

    const [window] = await query<{ newest: Date; oldest: Date }>(
      database,
      'SELECT max(created_at) AS newest, min(created_at) AS oldest FROM sensor_readings',
    );
    expect(result.shiftedByMs).toBe(
      LOADED_AT.getTime() - SAMPLE_HISTORY_TO.getTime(),
    );
    expect(window.newest.toISOString()).toBe(LOADED_AT.toISOString());
    expect(LOADED_AT.getTime() - window.oldest.getTime()).toBeLessThan(
      FOURTEEN_DAYS_MS,
    );
  });

  it('migrates a snapshot from an older server forward, as a deploy would', async () => {
    const database = createFreshDatabase();

    const result = await load(
      database,
      withHeaderChanged((header) => ({
        ...header,
        schemaMigration: OLDER_SCHEMA_MIGRATION,
      })),
    );

    expect(result.migratedForward).toContain(MIGRATION_AFTER_THE_OLDER_SCHEMA);
    const applied = await query<{ name: string }>(
      database,
      'SELECT name FROM migrations',
    );
    expect(applied).toHaveLength(ALL_MIGRATIONS.length);
  });

  it('loads the snapshot of a database upgraded release by release', async () => {
    const upgradedDatabase = createFreshDatabase();
    await upgradeReleaseByRelease(upgradedDatabase);
    const snapshot = await takeSnapshotOfOneReading(upgradedDatabase);

    const result = await load(createFreshDatabase(), streamLines(snapshot));

    expect(result.rowCounts).toEqual({ nodes: 1, sensor_readings: 1 });
    expect(result.migratedForward).toEqual([]);
  });

  it('leaves no rows behind from a snapshot cut short', async () => {
    const database = createFreshDatabase();

    await expect(
      load(
        database,
        withEndChanged(() => []),
      ),
    ).rejects.toThrow(/cut short/);

    expect(await countReadingsLeft(database)).toBe(0);
  });

  it('refuses rows that do not add up to the end line, leaving none behind', async () => {
    const database = createFreshDatabase();
    const overcounted = withEndChanged((end) => [
      {
        ...end,
        rowCounts: {
          ...end.rowCounts,
          sensor_readings: end.rowCounts['sensor_readings'] + 1,
        },
      },
    ]);

    await expect(load(database, overcounted)).rejects.toThrow(/do not add up/);

    expect(await countReadingsLeft(database)).toBe(0);
  });

  it('refuses rows of a table the end line leaves out, leaving none behind', async () => {
    const database = createFreshDatabase();
    const readingsLeftOut = withEndChanged((end) => {
      const { sensor_readings: _leftOut, ...otherCounts } = end.rowCounts;
      return [{ ...end, rowCounts: otherCounts }];
    });

    await expect(load(database, readingsLeftOut)).rejects.toThrow(
      /do not add up/,
    );

    expect(await countReadingsLeft(database)).toBe(0);
  });

  it('refuses a second header line, leaving no rows behind', async () => {
    const database = createFreshDatabase();
    await expect(load(database, withHeaderRepeatedBeforeEnd())).rejects.toThrow(
      /second header/,
    );

    expect(await countReadingsLeft(database)).toBe(0);
  });

  it('refuses lines after the end line, leaving no rows behind', async () => {
    const database = createFreshDatabase();

    await expect(
      load(
        database,
        withEndChanged((end) => [end, end]),
      ),
    ).rejects.toThrow(/after its end line/);

    expect(await countReadingsLeft(database)).toBe(0);
  });

  it('refuses a table a snapshot never exports', async () => {
    const database = createFreshDatabase();
    const intoMigrations = withRowsChanged('pin_transitions', (line) => ({
      ...line,
      table: 'migrations',
    }));

    await expect(load(database, intoMigrations)).rejects.toThrow(
      /never exports: migrations/,
    );
  });

  it('refuses a column the snapshot schema does not have', async () => {
    const database = createFreshDatabase();
    const withExtraColumn = withRowsChanged('zones', (line) => ({
      ...line,
      row: { ...line.row, colour: 'green' },
    }));

    await expect(load(database, withExtraColumn)).rejects.toThrow(
      /zones has no colour/,
    );
  });

  it('refuses a database that already holds a site', async () => {
    const database = createFreshDatabase();
    await load(database);

    await expect(load(database)).rejects.toThrow(/fresh one/);
  });

  it('refuses to load into production before it touches the database', async () => {
    const database = createFreshDatabase();

    await expect(
      load(database, readSnapshotLines(SAMPLE_SNAPSHOT), 'production'),
    ).rejects.toThrow(SnapshotLoadRefused);

    const tables = await query<{ table_name: string }>(
      database,
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(tables).toEqual([]);
  });
});
