import { inject } from 'vitest';
import { DataSource } from 'typeorm';
import { CalibrationMethod } from '@tempestas/domain';
import { postgresConnectionOptions } from '../common/postgres-connection';
import * as migrations from '../../migrations';
import { runAsSuperuser } from '../../migrations/round-trip/throwaway-postgres';
import { CalibrationStore, type KnownNode } from './calibration-store';

const throwawayPostgres = inject('throwawayPostgres');
const CALIBRATIONS_DATABASE = 'sensor_calibrations';
const SET_AT = new Date('2026-12-21T12:00:00Z');
const CLEARED_AT = new Date('2026-12-21T12:05:00Z');

const PATJI: KnownNode = {
  id: '00000000-0000-4000-8000-0000000000b1',
  slug: 'patji',
  capabilities: { contractVersion: 1, sensors: [], hasRtc: false },
};

let source: DataSource;
let store: CalibrationStore;

beforeAll(async () => {
  runAsSuperuser(
    throwawayPostgres.containerId,
    `CREATE DATABASE ${CALIBRATIONS_DATABASE} OWNER ${throwawayPostgres.username}`,
  );
  source = await new DataSource({
    ...postgresConnectionOptions(readSetting),
    migrations: Object.values(migrations),
  }).initialize();
  await source.runMigrations({ transaction: 'all' });
  await source.query(
    `INSERT INTO nodes (id, slug, display_name, capabilities) VALUES ($1, $2, $2, $3)`,
    [PATJI.id, PATJI.slug, PATJI.capabilities],
  );
  store = new CalibrationStore(source);
});

afterAll(() => source?.destroy());

beforeEach(async () => {
  await source.query('DELETE FROM sensor_calibration_changes');
  await source.query('DELETE FROM sensor_calibrations');
  await source.query('DELETE FROM sensor_readings');
});

function readSetting(name: string): string | undefined {
  const settings: Record<string, string> = {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(throwawayPostgres.port),
    DATABASE_USER: throwawayPostgres.username,
    DATABASE_PASSWORD: throwawayPostgres.password,
    DATABASE_NAME: CALIBRATIONS_DATABASE,
  };
  return settings[name];
}

function setOffset(
  sensorId: string,
  newOffset: number | null,
  at = SET_AT,
  method = CalibrationMethod.SameMedium,
) {
  return store.saveChanges(
    [{ node: PATJI, sensorId, metric: 'temperature', newOffset, method }],
    at,
  );
}

describe('CalibrationStore on Postgres', () => {
  it('keeps one calibration per sensor and metric, replacing it on a second set', async () => {
    await setOffset('air-1', 0.33);
    await setOffset('air-1', 0.31, CLEARED_AT, CalibrationMethod.ByHand);

    expect(await store.listCalibrations()).toEqual([
      {
        nodeId: 'patji',
        sensorId: 'air-1',
        metric: 'temperature',
        offset: 0.31,
        method: CalibrationMethod.ByHand,
        setAt: CLEARED_AT.toISOString(),
      },
    ]);
  });

  it('logs every set and clear with the old and new offset, newest first', async () => {
    await setOffset('air-1', 0.33);
    const [cleared] = await setOffset('air-1', null, CLEARED_AT);

    expect(cleared).toEqual(
      expect.objectContaining({ oldOffset: 0.33, newOffset: null }),
    );
    expect(await store.listChanges(10)).toEqual([
      expect.objectContaining({
        nodeId: 'patji',
        oldOffset: 0.33,
        newOffset: null,
        changedAt: CLEARED_AT.toISOString(),
      }),
      expect.objectContaining({ oldOffset: null, newOffset: 0.33 }),
    ]);
    expect(await store.listCalibrations()).toEqual([]);
  });

  it('writes nothing for a clear that finds no calibration', async () => {
    await expect(setOffset('air-1', null)).resolves.toEqual([]);
    expect(await store.listChanges(10)).toEqual([]);
  });

  it('writes nothing for an offset that is already stored, keeping its method and time', async () => {
    await setOffset('air-1', 0.33, SET_AT, CalibrationMethod.ByHand);

    await expect(setOffset('air-1', 0.33, CLEARED_AT)).resolves.toEqual([]);

    expect(await store.listChanges(10)).toHaveLength(1);
    expect(await store.listCalibrations()).toEqual([
      expect.objectContaining({
        offset: 0.33,
        method: CalibrationMethod.ByHand,
        setAt: SET_AT.toISOString(),
      }),
    ]);
  });

  it('saves a batch whole or not at all', async () => {
    const ghost: KnownNode = {
      ...PATJI,
      id: '00000000-0000-4000-8000-0000000000ff',
    };
    await expect(
      store.saveChanges(
        [
          {
            node: PATJI,
            sensorId: 'air-1',
            metric: 'temperature',
            newOffset: 0.33,
            method: CalibrationMethod.SameMedium,
          },
          {
            node: ghost,
            sensorId: 'air-2',
            metric: 'temperature',
            newOffset: -0.29,
            method: CalibrationMethod.SameMedium,
          },
        ],
        SET_AT,
      ),
    ).rejects.toThrow();

    expect(await store.listCalibrations()).toEqual([]);
    expect(await store.listChanges(10)).toEqual([]);
  });

  it('averages from the raw value where a row kept one, and the stored value where it did not', async () => {
    await source.query(
      `INSERT INTO sensor_readings (node_id, sensor_id, temperature, raw_temperature, created_at)
       VALUES ($1, 'air-1', 13.08, 12.75, '2026-12-21T11:59:00Z'),
              ($1, 'air-1', 12.80, NULL, '2026-12-21T11:59:10Z'),
              ($1, 'air-1', 99, 99, '2026-12-21T11:00:00Z')`,
      [PATJI.id],
    );

    const samples = await store.readRawSamples(PATJI, 'air-1', 'temperature', {
      from: new Date('2026-12-21T11:58:00Z'),
      to: SET_AT,
    });

    expect(samples.map((sample) => sample.value)).toEqual([12.75, 12.8]);
  });

  it('skips a window reading with no value for the metric', async () => {
    await source.query(
      `INSERT INTO sensor_readings (node_id, sensor_id, temperature, co2, created_at)
       VALUES ($1, 'scd4x-0', 20, NULL, '2026-12-21T11:59:00Z'),
              ($1, 'scd4x-0', 20, 812, '2026-12-21T11:59:10Z')`,
      [PATJI.id],
    );

    const samples = await store.readRawSamples(PATJI, 'scd4x-0', 'co2', {
      from: new Date('2026-12-21T11:58:00Z'),
      to: SET_AT,
    });

    expect(samples.map((sample) => sample.value)).toEqual([812]);
  });

  it('knows a sensor that has reported from one that never has', async () => {
    await source.query(
      `INSERT INTO sensor_readings (node_id, sensor_id, temperature, created_at)
       VALUES ($1, 'pipes', 13.1, '2026-12-21T11:59:00Z')`,
      [PATJI.id],
    );

    expect(await store.hasSensorReported(PATJI, 'pipes')).toBe(true);
    expect(await store.hasSensorReported(PATJI, 'no-such-probe')).toBe(false);
  });

  it('finds a node by its slug or its id', async () => {
    expect(await store.findNodeBySlug('patji')).toEqual(
      expect.objectContaining({ id: PATJI.id }),
    );
    expect(await store.findNodeById(PATJI.id)).toEqual(
      expect.objectContaining({ slug: 'patji' }),
    );
    expect(await store.findNodeBySlug('ghost')).toBeNull();
  });
});
