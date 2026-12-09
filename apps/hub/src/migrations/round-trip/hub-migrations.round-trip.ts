import type { DataSource } from 'typeorm';
import { createMigrationDataSource } from '../../migrate';
import { createHubDatabase, dumpSchema } from './hub-databases';

const DATABASE = 'hub_round_trip';

describe('the hub migrations', () => {
  it('go up, all the way down, and up again to the same schema', async () => {
    const source = await createMigrationDataSource(
      createHubDatabase(DATABASE),
    ).initialize();
    try {
      await source.runMigrations({ transaction: 'each' });
      const schemaAfterFirstUp = dumpSchema(DATABASE);
      expect(schemaAfterFirstUp).toContain('CREATE TABLE public.people');

      while (await hasAppliedMigrations(source)) {
        await source.undoLastMigration({ transaction: 'each' });
      }
      expect(dumpSchema(DATABASE)).not.toContain('CREATE TABLE');

      await source.runMigrations({ transaction: 'each' });
      expect(dumpSchema(DATABASE)).toBe(schemaAfterFirstUp);
    } finally {
      await source.destroy();
    }
  });
});

async function hasAppliedMigrations(source: DataSource): Promise<boolean> {
  const applied: unknown[] = await source.query(
    'SELECT 1 FROM migrations LIMIT 1',
  );
  return applied.length > 0;
}
