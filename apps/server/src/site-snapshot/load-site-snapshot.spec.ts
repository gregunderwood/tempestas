import type { MigrationInterface } from 'typeorm';
import { FixedClock } from '../app/common/clock';
import { EnvironmentNameError } from '../app/common/environment-setting';
import {
  ALL_MIGRATIONS,
  SnapshotLoadRefused,
  buildInsert,
  calculateShiftToNow,
  listMigrationsUpTo,
  readHeader,
  refuseUnlessVirtualEnvironment,
  type FormatOneHeader,
  type MigrationClass,
} from './load-site-snapshot';
import {
  SITE_SNAPSHOT_SCHEMA_VERSION,
  type SiteSnapshotHeader,
} from './site-snapshot';

const HEADER: SiteSnapshotHeader = {
  kind: 'header',
  schemaVersion: SITE_SNAPSHOT_SCHEMA_VERSION,
  sourceController: 'sample-site',
  serverVersion: null,
  schemaMigration: 'AddNodeUpdates1795546658688',
  takenAt: '2026-11-28T20:00:00+00:00',
  historyDays: 14,
  historyFrom: '2026-11-14T20:00:00+00:00',
  historyTo: '2026-11-28T20:00:00.000+00:00',
};

function writeInFormatOne({
  sourceController,
  ...header
}: SiteSnapshotHeader): FormatOneHeader {
  return { ...header, schemaVersion: 1, sourceBox: sourceController };
}

function migrationNamed(name: string): MigrationClass {
  return class implements MigrationInterface {
    name = name;
    async up(): Promise<void> {
      return;
    }
    async down(): Promise<void> {
      return;
    }
  };
}

describe('refuseUnlessVirtualEnvironment', () => {
  it('lets a virtual environment load a snapshot', () => {
    expect(() => refuseUnlessVirtualEnvironment('sandbox')).not.toThrow();
  });

  it('refuses production, so a real database is never overwritten with a copy of itself', () => {
    expect(() => refuseUnlessVirtualEnvironment('production')).toThrow(
      SnapshotLoadRefused,
    );
  });

  it('refuses an unset name, which means production', () => {
    expect(() => refuseUnlessVirtualEnvironment(undefined)).toThrow(
      SnapshotLoadRefused,
    );
  });

  it('refuses a name that is not one rather than guessing', () => {
    expect(() => refuseUnlessVirtualEnvironment('Sandbox!')).toThrow(
      EnvironmentNameError,
    );
  });
});

describe('readHeader', () => {
  it('reads a header in the format this checkout knows', () => {
    expect(readHeader(HEADER)).toBe(HEADER);
  });

  it('reads the first format, whose header called the controller a box', () => {
    expect(readHeader(writeInFormatOne(HEADER))).toEqual({
      ...HEADER,
      schemaVersion: 1,
    });
  });

  it('refuses a file that does not start with its header', () => {
    expect(() =>
      readHeader({ kind: 'end', rowCounts: {}, durationMs: 0 }),
    ).toThrow(SnapshotLoadRefused);
    expect(() => readHeader(undefined)).toThrow(SnapshotLoadRefused);
  });

  it('refuses a format version it does not know', () => {
    expect(() =>
      readHeader({
        ...HEADER,
        schemaVersion: SITE_SNAPSHOT_SCHEMA_VERSION + 1,
      }),
    ).toThrow(/format 3/);
  });
});

describe('listMigrationsUpTo', () => {
  const migrations = [
    migrationNamed('First1'),
    migrationNamed('Second2'),
    migrationNamed('Third3'),
  ];

  it('stops at the migration the snapshot was taken at', () => {
    expect(listMigrationsUpTo('Second2', migrations)).toEqual(
      migrations.slice(0, 2),
    );
  });

  it('refuses a snapshot from a server newer than this checkout', () => {
    expect(() => listMigrationsUpTo('Fourth4', migrations)).toThrow(
      SnapshotLoadRefused,
    );
  });

  it('refuses a snapshot whose schema is unknown', () => {
    expect(() => listMigrationsUpTo(null, migrations)).toThrow(
      SnapshotLoadRefused,
    );
  });

  it('knows every migration of this checkout by the name the migrations table records', () => {
    const NewestMigration = ALL_MIGRATIONS[ALL_MIGRATIONS.length - 1];

    expect(listMigrationsUpTo(new NewestMigration().name ?? null)).toEqual(
      ALL_MIGRATIONS,
    );
  });
});

describe('calculateShiftToNow', () => {
  it('moves the newest reading onto now', () => {
    const clock = new FixedClock(new Date('2026-11-30T20:00:00Z'));

    expect(calculateShiftToNow(HEADER, clock)).toBe(2 * 24 * 60 * 60 * 1000);
  });
});

describe('buildInsert', () => {
  it('shifts only the time columns', () => {
    const insert = buildInsert(
      'sensor_readings',
      ['id', 'temperature', 'created_at'],
      new Set(['created_at']),
    );

    expect(insert).toContain(
      'INSERT INTO "sensor_readings" ("id", "temperature", "created_at")',
    );
    expect(insert).toContain(
      'SELECT "id", "temperature", "created_at" + $2::interval',
    );
    expect(insert).toContain(
      'json_populate_recordset(NULL::"sensor_readings", $1::json)',
    );
  });
});
