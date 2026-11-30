import {
  SNAPSHOT_TABLES,
  findExportedSecretLookingColumns,
  findUnclassifiedTables,
  findUnreviewedColumns,
  isSecretLookingColumn,
} from './snapshot-tables';

describe('isSecretLookingColumn', () => {
  it.each([
    'write_token',
    'password_hash',
    'broker_credentials',
    'enrollment_code',
    'enrolment_code',
    'api_key',
    'client_secret',
  ])('treats %s as secret', (columnName) => {
    expect(isSecretLookingColumn(columnName)).toBe(true);
  });

  it.each(['pin', 'slug', 'capabilities', 'boot_id', 'node_seq'])(
    'treats %s as ordinary',
    (columnName) => {
      expect(isSecretLookingColumn(columnName)).toBe(false);
    },
  );
});

describe('the snapshot tables', () => {
  it('export no column whose name looks secret', () => {
    const secretLooking = SNAPSHOT_TABLES.flatMap((table) =>
      table.columns.filter(isSecretLookingColumn),
    );

    expect(secretLooking).toEqual([]);
  });
});

describe('findUnclassifiedTables', () => {
  it('reports a table that is neither exported nor left out', () => {
    expect(
      findUnclassifiedTables(['zones', 'node_updates', 'enrollment_codes']),
    ).toEqual(['enrollment_codes']);
  });
});

describe('findUnreviewedColumns', () => {
  it('reports a new column of an exported table', () => {
    expect(
      findUnreviewedColumns([
        { tableName: 'nodes', columnName: 'slug' },
        { tableName: 'nodes', columnName: 'write_token' },
      ]),
    ).toEqual([{ tableName: 'nodes', columnName: 'write_token' }]);
  });

  it('ignores the columns of a table left out', () => {
    expect(
      findUnreviewedColumns([
        { tableName: 'node_updates', columnName: 'reason' },
      ]),
    ).toEqual([]);
  });
});

describe('findExportedSecretLookingColumns', () => {
  it('ignores a secret-looking column the export does not list', () => {
    expect(
      findExportedSecretLookingColumns([
        { tableName: 'nodes', columnName: 'write_token' },
      ]),
    ).toEqual([]);
  });
});
