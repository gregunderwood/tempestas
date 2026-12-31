import { isVirtualEnvironment } from '@tempestas/domain';
import { DataSource, type MigrationInterface, type QueryRunner } from 'typeorm';
import type { Clock } from '../app/common/clock';
import { resolveEnvironmentName } from '../app/common/environment-setting';
import {
  postgresConnectionOptions,
  type ReadSetting,
} from '../app/common/postgres-connection';
import * as migrations from '../migrations';
import type {
  SiteSnapshotEnd,
  SiteSnapshotHeader,
  SiteSnapshotLine,
  SiteSnapshotRow,
} from './site-snapshot';
import { SNAPSHOT_TABLES } from './snapshot-tables';

export const ROWS_PER_INSERT = 1000;
const TIME_COLUMN_TYPE = 'timestamp with time zone';

/** A snapshot, database or environment a virtual environment must not be built from or into. */
export class SnapshotLoadRefused extends Error {}

/** The first format's header, which called the controller a box. */
export type FormatOneHeader = Omit<SiteSnapshotHeader, 'sourceController'> & {
  sourceBox: string;
};

const HEADER_READERS: Readonly<
  Record<
    number,
    (header: SiteSnapshotHeader | FormatOneHeader) => SiteSnapshotHeader
  >
> = {
  1: (header) => readFormatOneHeader(header as FormatOneHeader),
  2: (header) => header as SiteSnapshotHeader,
};

function readFormatOneHeader({
  sourceBox,
  ...header
}: FormatOneHeader): SiteSnapshotHeader {
  return { ...header, sourceController: sourceBox };
}

export type MigrationClass = new () => MigrationInterface;

export const ALL_MIGRATIONS: readonly MigrationClass[] =
  Object.values(migrations);

export interface SiteSnapshotLoadRequest {
  environment: string | undefined;
  readSetting: ReadSetting;
  clock: Clock;
}

export interface SiteSnapshotLoadResult {
  header: SiteSnapshotHeader;
  rowCounts: Record<string, number>;
  shiftedByMs: number;
  migratedForward: string[];
}

export async function loadSiteSnapshot(
  lines: AsyncIterable<SiteSnapshotLine>,
  request: SiteSnapshotLoadRequest,
): Promise<SiteSnapshotLoadResult> {
  refuseUnlessVirtualEnvironment(request.environment);
  const remainingLines = lines[Symbol.asyncIterator]();
  const header = readHeader((await remainingLines.next()).value);
  const migrationsAtSnapshot = listMigrationsUpTo(header.schemaMigration);
  const shiftedByMs = calculateShiftToNow(header, request.clock);

  const rowCounts = await withDataSource(
    request.readSetting,
    migrationsAtSnapshot,
    async (source) => {
      await refuseUnlessEmpty(source);
      await source.runMigrations({ transaction: 'all' });
      return insertRows(source, iterateRest(remainingLines), shiftedByMs);
    },
  );
  const migratedForward = await withDataSource(
    request.readSetting,
    ALL_MIGRATIONS,
    async (source) => {
      const applied = await source.runMigrations({ transaction: 'all' });
      return applied.map((migration) => migration.name);
    },
  );
  return { header, rowCounts, shiftedByMs, migratedForward };
}

// The snapshot keeps no environment of its own: whatever it came from, it loads only into a virtual one.
export function refuseUnlessVirtualEnvironment(
  configuredName: string | undefined,
): void {
  const name = resolveEnvironmentName(configuredName);
  if (!isVirtualEnvironment(name)) {
    throw new SnapshotLoadRefused(
      'A site snapshot loads only into a virtual environment: set TEMPESTAS_ENVIRONMENT to its name, never production.',
    );
  }
}

export function readHeader(
  line: SiteSnapshotLine | FormatOneHeader | undefined,
): SiteSnapshotHeader {
  if (line?.kind !== 'header') {
    throw new SnapshotLoadRefused(
      'A site snapshot starts with its header line.',
    );
  }
  const readKnownFormat = HEADER_READERS[line.schemaVersion];
  if (!readKnownFormat) {
    throw new SnapshotLoadRefused(
      `Snapshot format ${line.schemaVersion} is not one this checkout reads (it reads ${Object.keys(HEADER_READERS).join(' and ')}).`,
    );
  }
  return readKnownFormat(line);
}

// The rows have the shape of the source's newest migration, so they go in there and migrate forward from it.
export function listMigrationsUpTo(
  schemaMigration: string | null,
  allMigrations: readonly MigrationClass[] = ALL_MIGRATIONS,
): MigrationClass[] {
  const names = allMigrations.map(nameMigration);
  const snapshotIndex = schemaMigration ? names.indexOf(schemaMigration) : -1;
  if (snapshotIndex < 0) {
    throw new SnapshotLoadRefused(
      `The snapshot's schema is ${schemaMigration ?? 'unknown'}, which this checkout does not have: ` +
        'take it from a server no newer than this checkout, or update the checkout.',
    );
  }
  return allMigrations.slice(0, snapshotIndex + 1);
}

function nameMigration(migration: MigrationClass): string {
  return new migration().name ?? migration.name;
}

// The newest reading lands on now, so the reports' last 14 days are the snapshot's.
export function calculateShiftToNow(
  header: SiteSnapshotHeader,
  clock: Clock,
): number {
  return clock.now().getTime() - Date.parse(header.historyTo);
}

async function withDataSource<Result>(
  readSetting: ReadSetting,
  migrationsToRun: readonly MigrationClass[],
  use: (source: DataSource) => Promise<Result>,
): Promise<Result> {
  const source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    logging: ['error'],
    migrations: [...migrationsToRun],
  }).initialize();
  try {
    return await use(source);
  } finally {
    await source.destroy();
  }
}

async function refuseUnlessEmpty(source: DataSource): Promise<void> {
  const [{ table_count: tableCount }]: { table_count: string }[] =
    await source.query(
      `SELECT count(*) AS table_count FROM information_schema.tables WHERE table_schema = 'public'`,
    );
  if (Number(tableCount) > 0) {
    throw new SnapshotLoadRefused(
      'The database already has tables: a snapshot loads only into a fresh one.',
    );
  }
}

async function* iterateRest<Line>(
  iterator: AsyncIterator<Line>,
): AsyncGenerator<Line> {
  for (;;) {
    const next = await iterator.next();
    if (next.done) {
      return;
    }
    yield next.value;
  }
}

// One transaction, so a snapshot cut short leaves no half-loaded site behind.
async function insertRows(
  source: DataSource,
  lines: AsyncIterable<SiteSnapshotLine>,
  shiftedByMs: number,
): Promise<Record<string, number>> {
  const queryRunner = source.createQueryRunner();
  await queryRunner.connect();
  await queryRunner.startTransaction();
  try {
    const writer = new RowWriter(queryRunner, shiftedByMs);
    const end = await writeUntilEnd(lines, writer);
    await writer.flush();
    refuseMismatchedCounts(end, writer.rowCounts);
    await markNodesOffline(queryRunner);
    await queryRunner.commitTransaction();
    return writer.rowCounts;
  } catch (loadError) {
    await queryRunner.rollbackTransaction();
    throw loadError;
  } finally {
    await queryRunner.release();
  }
}

async function writeUntilEnd(
  lines: AsyncIterable<SiteSnapshotLine>,
  writer: RowWriter,
): Promise<SiteSnapshotEnd> {
  let end: SiteSnapshotEnd | null = null;
  for await (const line of lines) {
    if (end) {
      throw new SnapshotLoadRefused('The snapshot goes on after its end line.');
    }
    if (line.kind === 'end') {
      end = line;
    } else if (line.kind === 'row') {
      await writer.add(line);
    } else {
      throw new SnapshotLoadRefused(
        `A second ${line.kind} line in the snapshot.`,
      );
    }
  }
  if (!end) {
    throw new SnapshotLoadRefused(
      'The snapshot has no end line, so it was cut short.',
    );
  }
  return end;
}

function refuseMismatchedCounts(
  end: SiteSnapshotEnd,
  rowCounts: Record<string, number>,
): void {
  const tables = new Set([
    ...Object.keys(end.rowCounts),
    ...Object.keys(rowCounts),
  ]);
  const mismatched = [...tables].filter(
    (table) => (end.rowCounts[table] ?? 0) !== (rowCounts[table] ?? 0),
  );
  if (mismatched.length > 0) {
    throw new SnapshotLoadRefused(
      `The snapshot's rows do not add up to its end line in ${mismatched.join(', ')}: ${JSON.stringify(end.rowCounts)} expected, ${JSON.stringify(rowCounts)} read.`,
    );
  }
}

// Every node is offline until its simulated agent says hello, not as the real site last saw it.
async function markNodesOffline(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query('UPDATE nodes SET online = false');
}

interface TableColumns {
  names: Set<string>;
  timeColumns: Set<string>;
}

class RowWriter {
  readonly rowCounts: Record<string, number> = {};
  private pendingTable: string | null = null;
  private pendingRows: Record<string, unknown>[] = [];
  private readonly columnsByTable = new Map<string, TableColumns>();

  constructor(
    private readonly queryRunner: QueryRunner,
    private readonly shiftedByMs: number,
  ) {}

  async add({ table, row }: SiteSnapshotRow): Promise<void> {
    if (
      table !== this.pendingTable ||
      this.pendingRows.length >= ROWS_PER_INSERT
    ) {
      await this.flush();
      this.pendingTable = table;
    }
    this.pendingRows.push(row);
    this.rowCounts[table] = (this.rowCounts[table] ?? 0) + 1;
  }

  async flush(): Promise<void> {
    const table = this.pendingTable;
    const rows = this.pendingRows;
    this.pendingRows = [];
    if (table === null || rows.length === 0) {
      return;
    }
    const columns = await this.readColumns(table);
    const rowColumns = listRowColumns(rows);
    refuseUnknownColumns(table, rowColumns, columns);
    const shiftedColumns = rowColumns.filter((column) =>
      columns.timeColumns.has(column),
    );
    const parameters: unknown[] = [JSON.stringify(rows)];
    if (shiftedColumns.length > 0) {
      parameters.push(`${this.shiftedByMs} milliseconds`);
    }
    await this.queryRunner.query(
      buildInsert(table, rowColumns, new Set(shiftedColumns)),
      parameters,
    );
  }

  private async readColumns(table: string): Promise<TableColumns> {
    refuseUnexportedTable(table);
    const cached = this.columnsByTable.get(table);
    if (cached) {
      return cached;
    }
    const schemaColumns: { column_name: string; data_type: string }[] =
      await this.queryRunner.query(
        `SELECT column_name, data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1`,
        [table],
      );
    const columns: TableColumns = {
      names: new Set(schemaColumns.map((column) => column.column_name)),
      timeColumns: new Set(
        schemaColumns
          .filter((column) => column.data_type === TIME_COLUMN_TYPE)
          .map((column) => column.column_name),
      ),
    };
    this.columnsByTable.set(table, columns);
    return columns;
  }
}

function refuseUnexportedTable(table: string): void {
  if (!SNAPSHOT_TABLES.some((snapshotTable) => snapshotTable.name === table)) {
    throw new SnapshotLoadRefused(
      `The snapshot holds a table a snapshot never exports: ${table}.`,
    );
  }
}

function listRowColumns(rows: Record<string, unknown>[]): string[] {
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}

function refuseUnknownColumns(
  table: string,
  rowColumns: string[],
  columns: TableColumns,
): void {
  const unknownColumns = rowColumns.filter(
    (column) => !columns.names.has(column),
  );
  if (unknownColumns.length > 0) {
    throw new SnapshotLoadRefused(
      `${table} has no ${unknownColumns.join(', ')} at the snapshot's schema.`,
    );
  }
}

// json_populate_recordset converts each value to its column's own type, jsonb and enums included.
export function buildInsert(
  table: string,
  rowColumns: string[],
  timeColumns: Set<string>,
): string {
  const columnList = rowColumns.map(quote).join(', ');
  const values = rowColumns
    .map((column) =>
      timeColumns.has(column)
        ? `${quote(column)} + $2::interval`
        : quote(column),
    )
    .join(', ');
  return `INSERT INTO ${quote(table)} (${columnList})
          SELECT ${values} FROM json_populate_recordset(NULL::${quote(table)}, $1::json)`;
}

function quote(identifier: string): string {
  return `"${identifier}"`;
}
