import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { DeviceRole, type ZoneRulesConfig } from '@tempestas/domain';
import { postgresConnectionOptions } from '../common/postgres-connection';
import * as migrations from '../../migrations';
import { runAsSuperuser } from '../../migrations/round-trip/throwaway-postgres';
import {
  ZoneRuleChangeStore,
  type RulesConfigReplacement,
} from './zone-rule-change-store';

const throwawayPostgres = inject('throwawayPostgres');
const RULE_CHANGES_DATABASE = 'zone_rule_changes';
const GREENHOUSE_ID = '00000000-0000-4000-8000-0000000000c1';
const UNKNOWN_ZONE_ID = '00000000-0000-0000-0000-000000000000';
const FIRST_APPLY = new Date('2026-12-27T12:00:00Z');
const SECOND_APPLY = new Date('2026-12-27T12:05:00Z');

const RULES_OFF: ZoneRulesConfig = {
  enabledRoles: [],
  sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
  rules: {},
  timezone: 'America/Vancouver',
};

const FROST_PROTECTION: ZoneRulesConfig = {
  enabledRoles: [DeviceRole.Heater, DeviceRole.HeatTape],
  sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
  rules: {
    heat_tape: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 4,
      offAtC: 6,
      onStale: 'on',
    },
    heater: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 2,
      offAtC: 5,
      onStale: 'on',
    },
  },
  timezone: 'America/Vancouver',
};

let source: DataSource;
let store: ZoneRuleChangeStore;

beforeAll(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${RULE_CHANGES_DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    migrations: Object.values(migrations),
  }).initialize();
  await source.runMigrations({ transaction: 'all' });
  store = new ZoneRuleChangeStore(source);
});

afterAll(() => source?.destroy());

beforeEach(async () => {
  await source.query('DELETE FROM zone_rule_changes');
  await source.query('DELETE FROM zones');
  await source.query(
    `INSERT INTO zones (id, slug, display_name, rules_config, updated_at)
       VALUES ($1, 'greenhouse', 'Greenhouse', $2, '2026-12-01T00:00:00Z')`,
    [GREENHOUSE_ID, RULES_OFF],
  );
});

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: RULE_CHANGES_DATABASE,
  };
  return settings[name];
}

function applyFrostProtection(changes: Partial<RulesConfigReplacement> = {}) {
  return store.replaceRulesConfig({
    zoneId: GREENHOUSE_ID,
    template: 'frost-protection',
    changedFrom: '192.168.10.20',
    changedAt: FIRST_APPLY,
    buildRulesConfig: () => FROST_PROTECTION,
    ...changes,
  });
}

async function readStoredRulesConfig(): Promise<unknown> {
  const [row] = await source.query(
    `SELECT rules_config AS "rulesConfig" FROM zones WHERE id = $1`,
    [GREENHOUSE_ID],
  );
  return row.rulesConfig;
}

describe('ZoneRuleChangeStore on Postgres', () => {
  it('saves the new rules and logs the old and new beside where and when', async () => {
    const replaced = await applyFrostProtection();

    expect(await readStoredRulesConfig()).toEqual(FROST_PROTECTION);
    expect(replaced?.zone).toMatchObject({
      id: GREENHOUSE_ID,
      slug: 'greenhouse',
      displayName: 'Greenhouse',
      rulesConfig: FROST_PROTECTION,
    });
    expect(await store.findChanges(GREENHOUSE_ID)).toEqual([
      {
        id: replaced?.change.id,
        zoneId: GREENHOUSE_ID,
        template: 'frost-protection',
        templateName: 'Frost protection',
        rulesConfigBefore: RULES_OFF,
        rulesConfigAfter: FROST_PROTECTION,
        changedFrom: '192.168.10.20',
        changedAt: FIRST_APPLY.toISOString(),
      },
    ]);
  });

  it('gives the builder the config as stored', async () => {
    const buildRulesConfig = vi.fn(() => FROST_PROTECTION);

    await applyFrostProtection({ buildRulesConfig });

    expect(buildRulesConfig).toHaveBeenCalledExactlyOnceWith(RULES_OFF);
  });

  it('moves the zone’s updated time on, so pages see a newer zone', async () => {
    const replaced = await applyFrostProtection();

    expect(Date.parse(replaced?.zone.updatedAt ?? '')).toBeGreaterThan(
      Date.parse('2026-12-01T00:00:00Z'),
    );
  });

  it('lists the newest change first, each with the one it replaced', async () => {
    await applyFrostProtection();
    await applyFrostProtection({
      template: 'greenhouse-co2',
      changedAt: SECOND_APPLY,
      buildRulesConfig: () => RULES_OFF,
    });

    const changes = await store.findChanges(GREENHOUSE_ID);

    expect(changes.map((change) => change.template)).toEqual([
      'greenhouse-co2',
      'frost-protection',
    ]);
    expect(changes[0].rulesConfigBefore).toEqual(FROST_PROTECTION);
  });

  it('keeps a stored config that is a list or a string, as it was, in the log', async () => {
    await source.query(`UPDATE zones SET rules_config = $2 WHERE id = $1`, [
      GREENHOUSE_ID,
      JSON.stringify(['not', 'a', 'config']),
    ]);

    await applyFrostProtection();

    const [change] = await store.findChanges(GREENHOUSE_ID);
    expect(change.rulesConfigBefore).toEqual(['not', 'a', 'config']);
  });

  it('changes and logs nothing when the builder refuses', async () => {
    await expect(
      applyFrostProtection({
        buildRulesConfig: () => {
          throw new Error('would not parse');
        },
      }),
    ).rejects.toThrow('would not parse');

    expect(await readStoredRulesConfig()).toEqual(RULES_OFF);
    expect(await store.findChanges(GREENHOUSE_ID)).toEqual([]);
  });

  it('answers null for a zone that does not exist, and logs nothing', async () => {
    expect(await applyFrostProtection({ zoneId: UNKNOWN_ZONE_ID })).toBeNull();
    expect(
      await source.query(
        'SELECT count(*)::int AS "count" FROM zone_rule_changes',
      ),
    ).toEqual([{ count: 0 }]);
  });

  it('forgets a zone’s changes with the zone', async () => {
    await applyFrostProtection();

    await source.query('DELETE FROM zones WHERE id = $1', [GREENHOUSE_ID]);

    expect(await store.findChanges(GREENHOUSE_ID)).toEqual([]);
  });
});
