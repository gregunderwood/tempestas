import * as postgresDriver from 'pg';

export type ReadSetting = (name: string) => string | undefined;

export const readProcessEnvironment: ReadSetting = (name) => process.env[name];

const DEFAULT_DATABASE_NAME = 'tempestas_hub';

export function postgresConnectionOptions(readSetting: ReadSetting) {
  return {
    type: 'postgres' as const,
    // Imported rather than left to typeorm's dynamic require, so the hub's generated package.json lists pg.
    driver: postgresDriver,
    host: readSetting('DATABASE_HOST') ?? '127.0.0.1',
    port: Number(readSetting('DATABASE_PORT') ?? 5432),
    username: readSetting('DATABASE_USER') ?? 'tempestas',
    password: readSetting('DATABASE_PASSWORD') ?? 'tempestas',
    database: readSetting('DATABASE_NAME') ?? DEFAULT_DATABASE_NAME,
    uuidExtension: 'pgcrypto' as const,
    // Never true: schema changes go through reviewed migrations only.
    synchronize: false,
  };
}
