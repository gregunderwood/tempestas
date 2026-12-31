import { inject } from 'vitest';
import { SUPERUSER, runDocker } from './throwaway-postgres';

const throwawayPostgres = inject('throwawayPostgres');
// Comments carry the pg_dump version, and \restrict carries a key that is random per dump.
const VOLATILE_DUMP_LINE = /^(--|\\restrict |\\unrestrict )/;
const MIGRATIONS_TABLE_COUNTER =
  /^SELECT pg_catalog\.setval\('public\.migrations_id_seq'/;

export function readDump(database: string, ...dumpOptions: string[]): string {
  const dump = runDocker(
    'exec',
    throwawayPostgres.containerId,
    'pg_dump',
    '--username',
    SUPERUSER,
    ...dumpOptions,
    database,
  );
  return dump
    .split('\n')
    .filter(
      (line) =>
        line.trim() !== '' &&
        !VOLATILE_DUMP_LINE.test(line) &&
        !MIGRATIONS_TABLE_COUNTER.test(line),
    )
    .join('\n');
}
