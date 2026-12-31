// Columns are listed, never `*`, so a column added later stays out of a snapshot until someone decides it is safe.
export interface SnapshotTable {
  name: string;
  columns: readonly string[];
  /** A column deliberately not exported, with why: a secret, or something a virtual environment must not have. */
  columnsLeftOut?: Readonly<Record<string, string>>;
  historyTimeColumn?: string;
}

export const SNAPSHOT_TABLES: readonly SnapshotTable[] = [
  {
    name: 'zones',
    columns: [
      'id',
      'slug',
      'display_name',
      'rules_config',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'nodes',
    columns: [
      'id',
      'slug',
      'display_name',
      'location',
      'kind',
      'status',
      'capabilities',
      'agent_name',
      'agent_version',
      'boot_id',
      'online',
      'last_seen_at',
      'zone_id',
      'sensor_settings',
      'board_settings',
      'board',
      'takes_config',
      'updates_through',
      'config_revision',
      'config_id',
      'settings_problem',
      'dead_man_s',
      'running_dead_man_s',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'devices',
    columns: [
      'id',
      'node_id',
      'zone_id',
      'name',
      'description',
      'gpio',
      'on_delay_duration',
      'on_at',
      'off_at',
      'on_level',
      'on_when_cut_off',
      'rules_enabled',
      'role',
      'input_btu_per_hour',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'sensor_readings',
    historyTimeColumn: 'created_at',
    columns: [
      'id',
      'node_id',
      'sensor_id',
      'temperature',
      'humidity',
      'co2',
      'raw_temperature',
      'raw_humidity',
      'raw_co2',
      'node_seq',
      'boot_id',
      'node_ts',
      'created_at',
    ],
  },
  {
    name: 'sensor_calibrations',
    columns: [
      'id',
      'node_id',
      'sensor_id',
      'metric',
      'additive_offset',
      'method',
      'set_at',
    ],
  },
  {
    name: 'sensor_calibration_changes',
    columns: [
      'id',
      'node_id',
      'sensor_id',
      'metric',
      'old_offset',
      'new_offset',
      'method',
      'changed_at',
    ],
  },
  {
    name: 'pin_transitions',
    historyTimeColumn: 'observed_at',
    columns: [
      'id',
      'node_id',
      'pin',
      'level',
      'known',
      'energised',
      'device_id',
      'role',
      'reason',
      'observed_at',
      'recorded_at',
    ],
  },
];

/** Every other table in the schema, with why a virtual environment does without it. A new table fails the spec until it is listed here or above. */
export const TABLES_LEFT_OUT: Readonly<Record<string, string>> = {
  migrations: 'bookkeeping; the newest name is the header’s schemaMigration',
  node_updates:
    'agent update history, which a virtual environment never replays',
  node_configurations:
    'what was sent to real nodes, which a virtual environment never replays',
  node_reboots:
    'reboots ordered of real nodes, which a virtual environment never replays',
  stale_sensor_periods:
    'derived by the rules, which a virtual environment runs itself',
  waiting_machines:
    'machines being added to the real broker, with a digest of each unused join code',
  waiting_boxes:
    'a view of waiting_machines, for a server from before that name',
  zone_rule_changes:
    'who applied which template, and from which address; a virtual environment starts from the zones as they are',
};

const SECRET_LOOKING_NAME =
  /token|passw|secret|credential|enrol|api_?key|private_?key|salt|hash|otp|pin_code/i;

export function isSecretLookingColumn(columnName: string): boolean {
  return SECRET_LOOKING_NAME.test(columnName);
}

export interface SchemaColumn {
  tableName: string;
  columnName: string;
}

export function findUnclassifiedTables(
  tableNames: readonly string[],
): string[] {
  const classified = new Set([
    ...SNAPSHOT_TABLES.map((table) => table.name),
    ...Object.keys(TABLES_LEFT_OUT),
  ]);
  return tableNames.filter((tableName) => !classified.has(tableName));
}

export function findUnreviewedColumns(
  schemaColumns: readonly SchemaColumn[],
): SchemaColumn[] {
  return schemaColumns.filter((schemaColumn) => {
    const table = findSnapshotTable(schemaColumn.tableName);
    return table !== undefined && !isReviewed(table, schemaColumn.columnName);
  });
}

function isReviewed(table: SnapshotTable, columnName: string): boolean {
  return (
    table.columns.includes(columnName) ||
    columnName in (table.columnsLeftOut ?? {})
  );
}

export function findExportedSecretLookingColumns(
  schemaColumns: readonly SchemaColumn[],
): SchemaColumn[] {
  return schemaColumns.filter(
    (schemaColumn) =>
      isExported(schemaColumn) &&
      isSecretLookingColumn(schemaColumn.columnName),
  );
}

function isExported(schemaColumn: SchemaColumn): boolean {
  return (
    findSnapshotTable(schemaColumn.tableName)?.columns.includes(
      schemaColumn.columnName,
    ) ?? false
  );
}

function findSnapshotTable(tableName: string): SnapshotTable | undefined {
  return SNAPSHOT_TABLES.find((table) => table.name === tableName);
}
