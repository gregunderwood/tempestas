import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as migrations from '..';

const MIGRATION_FILE = /^(\d+)-\w+\.ts$/;
const TRAILING_TIMESTAMP = /\d+$/;

describe("the hub's migrations barrel", () => {
  // The gate orders migrations by file name, while TypeORM orders them by the name field.
  it('lists every migration file in the directory, in timestamp order', () => {
    const timestampsOnDisk = readdirSync(join(__dirname, '..'))
      .map((fileName) => MIGRATION_FILE.exec(fileName)?.[1])
      .filter((timestamp) => timestamp !== undefined)
      .sort((first, second) => Number(first) - Number(second));
    const timestampsListed = Object.values(migrations).map(
      (migrationClass) => TRAILING_TIMESTAMP.exec(migrationClass.name)?.[0],
    );

    expect(timestampsListed).toEqual(timestampsOnDisk);
  });

  it('names each migration the same as its class', () => {
    for (const migrationClass of Object.values(migrations)) {
      expect(new migrationClass().name).toBe(migrationClass.name);
    }
  });
});
