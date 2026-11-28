import { Logger } from '@nestjs/common';
import { inject } from 'vitest';
import { DataSource, type Repository } from 'typeorm';
import { DeviceRole, type RuleDecision } from '@tempestas/domain';
import { postgresConnectionOptions } from '../common/postgres-connection';
import { ENTITIES } from '../entities';
import * as migrations from '../../migrations';
import { runAsSuperuser } from '../../migrations/round-trip/throwaway-postgres';
import { StaleSensorPeriodEntity } from './models';
import { findStaleSensorPeriodsOverlapping } from './stale-sensor-period-history';
import {
  StaleSensorPeriodLog,
  type RecordedZone,
} from './stale-sensor-period-log.service';

const STALE_SENSOR_PERIODS_DATABASE = 'stale_sensor_periods';
const NINE_PM = new Date('2026-11-27T04:00:00Z');
const TEN_PM = new Date('2026-11-27T05:00:00Z');
const ELEVEN_PM = new Date('2026-11-27T06:00:00Z');
const MIDNIGHT = new Date('2026-11-27T07:00:00Z');

const HEATER_HELD: RuleDecision = {
  role: DeviceRole.Heater,
  desired: 'noop',
  reason: 'sensor-stale',
  sourceNodeIds: ['patji'],
};
const HEATER_ON_FRESH_READINGS: RuleDecision = {
  ...HEATER_HELD,
  desired: 'on',
  reason: 'temp-below-setpoint',
};

const throwawayPostgres = inject('throwawayPostgres');

function connectToStaleSensorPeriodsDatabase(): DataSource {
  return new DataSource({
    ...postgresConnectionOptions(
      (name) =>
        ({
          DATABASE_HOST: '127.0.0.1',
          DATABASE_PORT: String(throwawayPostgres.port),
          DATABASE_USER: throwawayPostgres.username,
          DATABASE_PASSWORD: throwawayPostgres.password,
          DATABASE_NAME: STALE_SENSOR_PERIODS_DATABASE,
        })[name],
    ),
    entities: ENTITIES,
    migrations: Object.values(migrations),
  });
}

describe('stale-sensor periods against Postgres', () => {
  let source: DataSource;
  let periods: Repository<StaleSensorPeriodEntity>;
  let pumphouse: RecordedZone;

  beforeAll(async () => {
    runAsSuperuser(
      throwawayPostgres.containerId,
      `CREATE DATABASE ${STALE_SENSOR_PERIODS_DATABASE} OWNER ${throwawayPostgres.username}`,
    );
    source = await connectToStaleSensorPeriodsDatabase().initialize();
    await source.runMigrations({ transaction: 'all' });
    periods = source.getRepository(StaleSensorPeriodEntity);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await source?.destroy();
  });

  beforeEach(async () => {
    await source.query('TRUNCATE stale_sensor_periods, zones CASCADE');
    const [inserted] = await source.query(
      `INSERT INTO zones (slug, display_name, rules_config)
       VALUES ('pumphouse', 'Pumphouse', '{}'::jsonb) RETURNING id`,
    );
    pumphouse = { id: inserted.id, slug: 'pumphouse' };
  });

  it('keeps one row across a restart, and closes it when readings return', async () => {
    const beforeRestart = new StaleSensorPeriodLog(periods);
    await beforeRestart.recordEvaluation(pumphouse, [HEATER_HELD], NINE_PM);

    const afterRestart = new StaleSensorPeriodLog(periods);
    await afterRestart.recordEvaluation(pumphouse, [HEATER_HELD], TEN_PM);
    await afterRestart.recordEvaluation(
      pumphouse,
      [HEATER_ON_FRESH_READINGS],
      ELEVEN_PM,
    );

    const rows = await periods.find();
    expect(rows).toEqual([
      expect.objectContaining({
        zoneId: pumphouse.id,
        role: DeviceRole.Heater,
        policy: 'hold',
        startedAt: NINE_PM,
        endedAt: ELEVEN_PM,
      }),
    ]);
  });

  it('refuses a second open period for one zone and role', async () => {
    await periods.insert({
      zoneId: pumphouse.id,
      role: DeviceRole.Heater,
      policy: 'hold',
      startedAt: NINE_PM,
      endedAt: null,
    });
    await expect(
      periods.insert({
        zoneId: pumphouse.id,
        role: DeviceRole.Heater,
        policy: 'on',
        startedAt: TEN_PM,
        endedAt: null,
      }),
    ).rejects.toThrow(/ux_stale_sensor_periods_one_open/);
  });

  it('finds the periods overlapping a window, the open one included', async () => {
    const window = { from: TEN_PM, to: ELEVEN_PM };
    await periods.insert([
      {
        zoneId: pumphouse.id,
        role: DeviceRole.Heater,
        policy: 'hold',
        startedAt: new Date(NINE_PM.getTime() - 60_000),
        endedAt: NINE_PM,
      },
      {
        zoneId: pumphouse.id,
        role: DeviceRole.Heater,
        policy: 'on',
        startedAt: NINE_PM,
        endedAt: TEN_PM,
      },
      {
        zoneId: pumphouse.id,
        role: DeviceRole.HeatTape,
        policy: 'hold',
        startedAt: TEN_PM,
        endedAt: null,
      },
      {
        zoneId: pumphouse.id,
        role: DeviceRole.Heater,
        policy: 'hold',
        startedAt: MIDNIGHT,
        endedAt: null,
      },
    ]);

    const found = await findStaleSensorPeriodsOverlapping(periods, window);

    expect(
      found.map((period) => [period.role, period.policy, period.startedAt]),
    ).toEqual(
      expect.arrayContaining([
        [DeviceRole.HeatTape, 'hold', TEN_PM],
        [DeviceRole.Heater, 'on', NINE_PM],
      ]),
    );
    expect(found).toHaveLength(2);
  });

  it('goes with its zone when the zone is deleted', async () => {
    await periods.insert({
      zoneId: pumphouse.id,
      role: DeviceRole.Heater,
      policy: 'hold',
      startedAt: NINE_PM,
      endedAt: null,
    });
    await source.query('DELETE FROM zones WHERE id = $1', [pumphouse.id]);
    expect(await periods.count()).toBe(0);
  });
});
