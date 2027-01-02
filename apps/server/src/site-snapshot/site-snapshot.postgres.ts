import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { FixedClock } from '../app/common/clock';
import { postgresConnectionOptions } from '../app/common/postgres-connection';
import * as migrations from '../migrations';
import { runAsSuperuser } from '../migrations/round-trip/throwaway-postgres';
import {
  SITE_SNAPSHOT_SCHEMA_VERSION,
  exportSiteSnapshot,
  type SiteSnapshotEnd,
  type SiteSnapshotHeader,
  type SiteSnapshotLine,
  type SiteSnapshotRow,
} from './site-snapshot';
import {
  SNAPSHOT_TABLES,
  findExportedSecretLookingColumns,
  findUnclassifiedTables,
  findUnreviewedColumns,
  type SchemaColumn,
} from './snapshot-tables';

const throwawayPostgres = inject('throwawayPostgres');
const SITE_SNAPSHOT_DATABASE = 'site_snapshot';
const ZONE_ID = '00000000-0000-4000-8000-000000000001';
const NODE_ID = '00000000-0000-4000-8000-0000000000aa';
const NODE_SLUG = 'elantris';
const NEWEST_READING_AT = '2026-11-23T03:00:00.123456+00:00';
const FOURTEEN_DAYS_BEFORE_NEWEST = '2026-11-09T03:00:00.123456+00:00';
const TWENTY_DAYS_BEFORE_NEWEST = '2026-11-03T03:00:00Z';
const READINGS_IN_WINDOW = 5;
const SMALL_PAGE = 2;
const TAKEN_AT = new Date('2026-11-29T12:00:00Z');
const PLANTED_SECRET = 'planted-enrollment-code';

let source: DataSource;

beforeAll(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${SITE_SNAPSHOT_DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    migrations: Object.values(migrations),
  }).initialize();
  await source.runMigrations({ transaction: 'all' });
  await seedSite();
});

afterAll(() => source?.destroy());

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: SITE_SNAPSHOT_DATABASE,
  };
  return settings[name];
}

async function seedSite(): Promise<void> {
  await source.query(
    `INSERT INTO zones (id, slug, display_name, rules_config)
     VALUES ($1, 'greenhouse', 'Greenhouse', '{"enabledRoles": ["co2_generator"]}')`,
    [ZONE_ID],
  );
  await source.query(
    `INSERT INTO nodes (id, slug, display_name, status, capabilities, zone_id)
     VALUES ($1, $2, 'Elantris', 'admitted', '{"pins": [5]}', $3)`,
    [NODE_ID, NODE_SLUG, ZONE_ID],
  );
  await source.query(
    `INSERT INTO devices (node_id, zone_id, name, gpio, on_level, role)
     VALUES ($1, $2, 'Burner', 5, 0, 'co2_generator')`,
    [NODE_ID, ZONE_ID],
  );
  await insertReadingsAt([
    TWENTY_DAYS_BEFORE_NEWEST,
    FOURTEEN_DAYS_BEFORE_NEWEST,
    '2026-11-20T00:00:00Z',
    '2026-11-20T00:00:00Z',
    '2026-11-20T00:00:00Z',
    NEWEST_READING_AT,
  ]);
  await insertPinTransitionsAt([
    TWENTY_DAYS_BEFORE_NEWEST,
    '2026-11-21T00:00:00Z',
  ]);
  await insertCalibration();
}

// Older than the history window, since a calibration still applies however long ago it was set.
async function insertCalibration(): Promise<void> {
  await source.query(
    `INSERT INTO sensor_calibrations (node_id, sensor_id, metric, additive_offset, method, set_at)
     VALUES ($1, 'entrance', 'temperature', -0.33, 'same-medium', $2)`,
    [NODE_ID, TWENTY_DAYS_BEFORE_NEWEST],
  );
  await source.query(
    `INSERT INTO sensor_calibration_changes (node_id, sensor_id, metric, old_offset, new_offset, method, changed_at)
     VALUES ($1, 'entrance', 'temperature', NULL, -0.33, 'same-medium', $2)`,
    [NODE_ID, TWENTY_DAYS_BEFORE_NEWEST],
  );
}

async function insertReadingsAt(createdAts: string[]): Promise<void> {
  for (const createdAt of createdAts) {
    await source.query(
      `INSERT INTO sensor_readings (node_id, sensor_id, temperature, created_at)
       VALUES ($1, 'entrance', 21.5, $2)`,
      [NODE_ID, createdAt],
    );
  }
}

async function insertPinTransitionsAt(observedAts: string[]): Promise<void> {
  for (const observedAt of observedAts) {
    await source.query(
      `INSERT INTO pin_transitions (node_id, pin, level, known, energised, reason, observed_at)
       VALUES ($1, 5, 0, true, true, 'commanded', $2)`,
      [NODE_SLUG, observedAt],
    );
  }
}

async function takeSnapshot(
  rowsPerPage = SMALL_PAGE,
): Promise<SiteSnapshotLine[]> {
  const pageWrites: string[][] = [];
  await exportSiteSnapshot(
    source,
    {
      sourceController: NODE_SLUG,
      serverVersion: '0.4.0',
      historyDays: 14,
      clock: new FixedClock(TAKEN_AT),
      rowsPerPage,
    },
    async (pageLines) => {
      pageWrites.push(pageLines);
    },
  );
  expect(pageWrites.every((pageLines) => pageLines.length > 0)).toBe(true);
  return pageWrites.flat().map((line) => JSON.parse(line) as SiteSnapshotLine);
}

function rowsOf(lines: SiteSnapshotLine[], table: string): SiteSnapshotRow[] {
  return lines.filter(
    (line): line is SiteSnapshotRow =>
      line.kind === 'row' && line.table === table,
  );
}

async function readSchemaColumns(): Promise<SchemaColumn[]> {
  return source.query(
    `SELECT table_name AS "tableName", column_name AS "columnName"
       FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position`,
  );
}

describe('exportSiteSnapshot on Postgres', () => {
  it('starts with a header a virtual environment can check before reading on', async () => {
    const [newestMigration]: { name: string }[] = await source.query(
      'SELECT name FROM migrations ORDER BY id DESC LIMIT 1',
    );

    const [header] = await takeSnapshot();

    expect(header).toEqual<SiteSnapshotHeader>({
      kind: 'header',
      schemaVersion: SITE_SNAPSHOT_SCHEMA_VERSION,
      sourceController: NODE_SLUG,
      serverVersion: '0.4.0',
      schemaMigration: newestMigration.name,
      takenAt: TAKEN_AT.toISOString(),
      historyDays: 14,
      historyFrom: '2026-11-09T03:00:00.123456+00:00',
      historyTo: NEWEST_READING_AT,
    });
  });

  it('holds every zone, node and device', async () => {
    const lines = await takeSnapshot();

    expect(rowsOf(lines, 'zones')[0].row).toMatchObject({
      slug: 'greenhouse',
      rules_config: { enabledRoles: ['co2_generator'] },
    });
    expect(rowsOf(lines, 'nodes')[0].row).toMatchObject({
      slug: NODE_SLUG,
      status: 'admitted',
      capabilities: { pins: [5] },
    });
    expect(rowsOf(lines, 'devices')[0].row).toMatchObject({
      gpio: 5,
      on_level: 0,
      role: 'co2_generator',
    });
  });

  it('holds each reading of the window once, across pages that split equal timestamps', async () => {
    const readings = rowsOf(await takeSnapshot(), 'sensor_readings');

    const readingIds = readings.map((reading) => reading.row['id']);
    expect(readingIds).toHaveLength(READINGS_IN_WINDOW);
    expect(new Set(readingIds).size).toBe(READINGS_IN_WINDOW);
    expect(readings[0].row['created_at']).toBe(FOURTEEN_DAYS_BEFORE_NEWEST);
  });

  it('holds only the pin transitions of the window', async () => {
    const transitions = rowsOf(await takeSnapshot(), 'pin_transitions');

    expect(
      transitions.map((transition) => transition.row['observed_at']),
    ).toEqual(['2026-11-21T00:00:00+00:00']);
  });

  it("carries the site's calibrations and their log, however old", async () => {
    const lines = await takeSnapshot();

    expect(
      rowsOf(lines, 'sensor_calibrations').map((calibration) => [
        calibration.row['sensor_id'],
        calibration.row['additive_offset'],
      ]),
    ).toEqual([['entrance', -0.33]]);
    expect(rowsOf(lines, 'sensor_calibration_changes')).toHaveLength(1);
  });

  it('reads one row a page as completely as many', async () => {
    const oneRowAPage = await takeSnapshot(1);

    expect(oneRowAPage).toEqual(await takeSnapshot());
  });

  it('ends with the row count of every table, so a cut-short file shows', async () => {
    const lines = await takeSnapshot();

    expect(lines.at(-1)).toEqual<SiteSnapshotEnd>({
      kind: 'end',
      rowCounts: {
        zones: 1,
        nodes: 1,
        devices: 1,
        sensor_readings: READINGS_IN_WINDOW,
        sensor_calibrations: 1,
        sensor_calibration_changes: 1,
        pin_transitions: 1,
      },
      durationMs: 0,
    });
  });
});

describe('the columns a site snapshot reads', () => {
  it('lists every table in the schema as exported or left out', async () => {
    const tableNames = [
      ...new Set(
        (await readSchemaColumns()).map(
          (schemaColumn) => schemaColumn.tableName,
        ),
      ),
    ];

    expect(findUnclassifiedTables(tableNames)).toEqual([]);
  });

  it('lists every column of an exported table as exported or left out', async () => {
    expect(findUnreviewedColumns(await readSchemaColumns())).toEqual([]);
  });

  it('exports no column whose name looks secret', async () => {
    expect(findExportedSecretLookingColumns(await readSchemaColumns())).toEqual(
      [],
    );
  });

  it('names only columns the schema has', async () => {
    const schemaColumns = await readSchemaColumns();
    const exportedColumns = SNAPSHOT_TABLES.flatMap((table) =>
      table.columns.map((columnName) => ({
        tableName: table.name,
        columnName,
      })),
    );

    expect(schemaColumns).toEqual(expect.arrayContaining(exportedColumns));
  });

  describe('when a secret column is added to an exported table', () => {
    beforeAll(async () => {
      await source.query('ALTER TABLE nodes ADD COLUMN enrollment_code text');
      await source.query('UPDATE nodes SET enrollment_code = $1', [
        PLANTED_SECRET,
      ]);
    });

    afterAll(() =>
      source.query('ALTER TABLE nodes DROP COLUMN enrollment_code'),
    );

    it('fails the review until someone decides about it', async () => {
      expect(findUnreviewedColumns(await readSchemaColumns())).toEqual([
        { tableName: 'nodes', columnName: 'enrollment_code' },
      ]);
    });

    it('keeps it out of the snapshot meanwhile', async () => {
      const snapshotText = JSON.stringify(await takeSnapshot());

      expect(snapshotText).not.toContain(PLANTED_SECRET);
      expect(snapshotText).not.toContain('enrollment_code');
    });
  });
});
