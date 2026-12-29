import { execFileSync } from 'node:child_process';
import { inject } from 'vitest';
import type { ReadSetting } from '../../app/common/postgres-connection';

// Matches the shape the server's throwaway-postgres global setup provides.
interface ThrowawayPostgres {
  containerId: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    throwawayPostgres: ThrowawayPostgres;
  }
}

const SUPERUSER = 'postgres';

/** A database of its own in the throwaway container, so specs that run side by side do not share a schema. */
export function createHubDatabase(name: string): ReadSetting {
  const postgres = inject('throwawayPostgres');
  runInContainer(
    postgres.containerId,
    'psql',
    '--username',
    SUPERUSER,
    '--set',
    'ON_ERROR_STOP=1',
    '--command',
    `CREATE DATABASE ${name} OWNER ${postgres.username}`,
  );
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(postgres.port),
    DATABASE_USER: postgres.username,
    DATABASE_PASSWORD: postgres.password,
    DATABASE_NAME: name,
  };
  return (settingName) => settings[settingName];
}

export function dumpSchema(name: string): string {
  const postgres = inject('throwawayPostgres');
  return runInContainer(
    postgres.containerId,
    'pg_dump',
    '--username',
    SUPERUSER,
    '--schema-only',
    '--exclude-table=migrations',
    '--exclude-table=migrations_id_seq',
    name,
  )
    .split('\n')
    .filter((line) => !/^(--|\\restrict |\\unrestrict )/.test(line))
    .join('\n');
}

function runInContainer(containerId: string, ...command: string[]): string {
  return execFileSync('docker', ['exec', containerId, ...command], {
    encoding: 'utf8',
  });
}
