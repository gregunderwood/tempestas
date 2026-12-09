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

describe('the hub schema', () => {
  const SCHEMA_DATABASE = 'hub_schema_checks';
  let source: DataSource;

  beforeAll(async () => {
    source = await createMigrationDataSource(
      createHubDatabase(SCHEMA_DATABASE),
    ).initialize();
    await source.runMigrations({ transaction: 'each' });
    await source.query(`
      INSERT INTO people (id, email) VALUES
        ('00000000-0000-4000-8000-000000000001', 'visitor@example.com');
      INSERT INTO sites (id, slug, display_name, leader_address) VALUES
        ('00000000-0000-4000-8000-000000000002', 'taldain', 'Taldain', '100.64.0.50')`);
  });

  afterAll(async () => {
    await source?.destroy();
  });

  function insertGrant(role: string): Promise<unknown> {
    return source.query(
      `INSERT INTO site_grants (site_id, person_id, role)
        VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', $1)`,
      [role],
    );
  }

  function insertGrantEvent(role: string): Promise<unknown> {
    return source.query(
      `INSERT INTO site_grant_events (site_id, person_id, role, action)
        VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', $1, 'granted')`,
      [role],
    );
  }

  it.each(['operator', 'owner', 'Viewer'])(
    'refuses a grant, or a history line, with the role %s',
    async (role) => {
      await expect(insertGrant(role)).rejects.toThrow(
        /CHK_site_grants_role_is_viewer/,
      );
      await expect(insertGrantEvent(role)).rejects.toThrow(
        /CHK_site_grant_events_role_is_viewer/,
      );
    },
  );

  it('holds a person to one grant per site', async () => {
    await insertGrant('viewer');
    await expect(insertGrant('viewer')).rejects.toThrow(
      /UQ_site_grants_site_person/,
    );
  });

  it('refuses a slug that could not be a subdomain', async () => {
    await expect(
      source.query(
        `INSERT INTO sites (slug, display_name, leader_address) VALUES ('Tal_dain', 'x', '100.64.0.52')`,
      ),
    ).rejects.toThrow(/CHK_sites_slug_is_a_dns_label/);
  });
});

async function hasAppliedMigrations(source: DataSource): Promise<boolean> {
  const applied: unknown[] = await source.query(
    'SELECT 1 FROM migrations LIMIT 1',
  );
  return applied.length > 0;
}
