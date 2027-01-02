import type { DataSource, QueryRunner } from 'typeorm';
import type { Clock } from '../app/common/clock';
import { SNAPSHOT_TABLES, type SnapshotTable } from './snapshot-tables';

// A virtual environment refuses a version it does not know, so bump this on any change to what a line holds.
export const SITE_SNAPSHOT_SCHEMA_VERSION = 2;
export const DEFAULT_HISTORY_DAYS = 14;
export const DEFAULT_ROWS_PER_PAGE = 5000;
const STATEMENT_TIMEOUT = '30s';
const MIGRATIONS_TABLE = 'migrations';

export interface SiteSnapshotRequest {
  sourceController: string;
  serverVersion: string | null;
  historyDays: number;
  clock: Clock;
  rowsPerPage?: number;
}

export interface SiteSnapshotHeader {
  kind: 'header';
  schemaVersion: number;
  sourceController: string;
  serverVersion: string | null;
  schemaMigration: string | null;
  takenAt: string;
  historyDays: number;
  historyFrom: string;
  historyTo: string;
}

export interface SiteSnapshotRow {
  kind: 'row';
  table: string;
  row: Record<string, unknown>;
}

export interface SiteSnapshotEnd {
  kind: 'end';
  rowCounts: Record<string, number>;
  durationMs: number;
}

export type SiteSnapshotLine =
  SiteSnapshotHeader | SiteSnapshotRow | SiteSnapshotEnd;

/** Called once a page, not once a row: half a million awaited writes cost more than the queries. */
export type WriteLines = (lines: string[]) => Promise<void>;

interface HistoryWindow {
  historyFrom: string;
  historyTo: string;
}

interface PageRow {
  row_json: string;
  cursor_values: string[];
}

export async function exportSiteSnapshot(
  source: DataSource,
  request: SiteSnapshotRequest,
  writeLines: WriteLines,
): Promise<SiteSnapshotEnd> {
  const startedAt = request.clock.now();
  const queryRunner = source.createQueryRunner();
  await queryRunner.connect();
  try {
    await beginReadOnlySnapshot(queryRunner);
    const header = await readHeader(queryRunner, request, startedAt);
    await writeLines([JSON.stringify(header)]);
    const rowCounts: Record<string, number> = {};
    for (const table of SNAPSHOT_TABLES) {
      rowCounts[table.name] = await exportTable(queryRunner, table, {
        historyFrom: header.historyFrom,
        rowsPerPage: request.rowsPerPage ?? DEFAULT_ROWS_PER_PAGE,
        writeLines,
      });
    }
    const end: SiteSnapshotEnd = {
      kind: 'end',
      rowCounts,
      durationMs: request.clock.now().getTime() - startedAt.getTime(),
    };
    await writeLines([JSON.stringify(end)]);
    return end;
  } finally {
    await rollBackQuietly(queryRunner);
    await queryRunner.release();
  }
}

// A rollback on a dropped connection throws too, and would hide the error that dropped it.
async function rollBackQuietly(queryRunner: QueryRunner): Promise<void> {
  try {
    await queryRunner.query('ROLLBACK');
  } catch {
    return;
  }
}

// Read only, so a mistake here cannot write; one snapshot, so every page agrees with the header.
async function beginReadOnlySnapshot(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(
    'START TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
  );
  await queryRunner.query(
    `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`,
  );
  await queryRunner.query(`SET LOCAL TIME ZONE 'UTC'`);
}

async function readHeader(
  queryRunner: QueryRunner,
  request: SiteSnapshotRequest,
  startedAt: Date,
): Promise<SiteSnapshotHeader> {
  const window = await readHistoryWindow(queryRunner, request.historyDays);
  return {
    kind: 'header',
    schemaVersion: SITE_SNAPSHOT_SCHEMA_VERSION,
    sourceController: request.sourceController,
    serverVersion: request.serverVersion,
    schemaMigration: await readNewestMigration(queryRunner),
    takenAt: startedAt.toISOString(),
    historyDays: request.historyDays,
    ...window,
  };
}

// Ends at the newest reading, not now, so a snapshot of an old backup still holds its full window.
async function readHistoryWindow(
  queryRunner: QueryRunner,
  historyDays: number,
): Promise<HistoryWindow> {
  const [window]: { history_from: string; history_to: string }[] =
    await queryRunner.query(
      `SELECT to_json(newest - make_interval(days => $1)) #>> '{}' AS history_from,
              to_json(newest) #>> '{}' AS history_to
         FROM (SELECT coalesce(max(created_at), now()) AS newest FROM sensor_readings) newest_reading`,
      [historyDays],
    );
  return { historyFrom: window.history_from, historyTo: window.history_to };
}

async function readNewestMigration(
  queryRunner: QueryRunner,
): Promise<string | null> {
  const [newest]: { name: string }[] = await queryRunner.query(
    `SELECT name FROM "${MIGRATIONS_TABLE}" ORDER BY id DESC LIMIT 1`,
  );
  return newest?.name ?? null;
}

interface TableExport {
  historyFrom: string;
  rowsPerPage: number;
  writeLines: WriteLines;
}

// Keyset pages, so each query reads one index range of at most rowsPerPage rows however long the history.
async function exportTable(
  queryRunner: QueryRunner,
  table: SnapshotTable,
  { historyFrom, rowsPerPage, writeLines }: TableExport,
): Promise<number> {
  let exportedRows = 0;
  let afterCursor: string[] | null = null;
  for (;;) {
    const page = await readPage(queryRunner, table, {
      historyFrom,
      afterCursor,
      rowsPerPage,
    });
    if (page.length === 0) {
      return exportedRows;
    }
    await writeLines(
      page.map(
        (pageRow) =>
          `{"kind":"row","table":${JSON.stringify(table.name)},"row":${pageRow.row_json}}`,
      ),
    );
    exportedRows += page.length;
    if (page.length < rowsPerPage) {
      return exportedRows;
    }
    afterCursor = page[page.length - 1].cursor_values;
  }
}

interface PageRequest {
  historyFrom: string;
  afterCursor: string[] | null;
  rowsPerPage: number;
}

function readPage(
  queryRunner: QueryRunner,
  table: SnapshotTable,
  pageRequest: PageRequest,
): Promise<PageRow[]> {
  const parameters = new QueryParameters();
  const conditions = buildPageConditions(table, pageRequest, parameters);
  const where =
    conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return queryRunner.query(
    `SELECT json_build_object(${buildRowObject(table)})::text AS row_json,
            ARRAY[${buildCursorValues(table)}] AS cursor_values
       FROM ${quote(table.name)}
       ${where}
      ORDER BY ${listQuotedKeyset(table)}
      LIMIT ${parameters.add(pageRequest.rowsPerPage)}`,
    parameters.values,
  );
}

class QueryParameters {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

function buildPageConditions(
  table: SnapshotTable,
  { historyFrom, afterCursor }: PageRequest,
  parameters: QueryParameters,
): string[] {
  const conditions: string[] = [];
  if (table.historyTimeColumn) {
    conditions.push(
      `${quote(table.historyTimeColumn)} >= ${parameters.add(historyFrom)}::timestamptz`,
    );
  }
  if (afterCursor) {
    const cursor = afterCursor.map((value) => parameters.add(value));
    conditions.push(`(${listQuotedKeyset(table)}) > (${cursor.join(', ')})`);
    // The index is on the time column alone, which cannot serve the row comparison; this starts its range at the cursor.
    conditions.push(`${quote(listKeysetColumns(table)[0])} >= ${cursor[0]}`);
  }
  return conditions;
}

function buildRowObject(table: SnapshotTable): string {
  return table.columns
    .map((column) => `'${column}', ${quote(column)}`)
    .join(', ');
}

// Text, not a Date: a Date rounds away the microseconds a timestamptz keeps, and the next page would skip rows.
function buildCursorValues(table: SnapshotTable): string {
  return listKeysetColumns(table)
    .map((column) => `to_json(${quote(column)}) #>> '{}'`)
    .join(', ');
}

function listQuotedKeyset(table: SnapshotTable): string {
  return listKeysetColumns(table).map(quote).join(', ');
}

function listKeysetColumns(table: SnapshotTable): string[] {
  return table.historyTimeColumn ? [table.historyTimeColumn, 'id'] : ['id'];
}

function quote(identifier: string): string {
  return `"${identifier}"`;
}
