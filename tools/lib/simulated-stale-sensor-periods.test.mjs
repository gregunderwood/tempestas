import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findOutage } from './simulated-outage.mjs';
import { buildOutageStalePeriods } from './simulated-stale-sensor-periods.mjs';
import { buildReplaceStalePeriodsSql } from './reading-history-sql.mjs';

const TIMEZONE = 'America/Edmonton';
const NOW = new Date('2026-11-23T20:30:00Z');
const FIRST_REAL_READING_AT = new Date('2026-11-23T20:00:00Z');
const PUMPHOUSE_ID = '00000000-0000-0000-0000-0000000000bb';
const TWO_MINUTES_MS = 120000;

const PUMPHOUSE = {
  zoneId: PUMPHOUSE_ID,
  rulesConfig: {
    enabledRoles: ['heater', 'heat_tape'],
    sensorPolicy: { default: { source: 'min', maxAgeMs: TWO_MINUTES_MS } },
    rules: {
      heater: {
        kind: 'thermostat',
        mode: 'heat',
        onAtC: 3,
        offAtC: 6,
        onStale: 'on',
      },
      heat_tape: {
        kind: 'thermostat',
        mode: 'heat',
        onAtC: 2,
        offAtC: 4,
        onStale: 'hold',
      },
    },
    timezone: TIMEZONE,
  },
};

function probe(overrides = {}) {
  return {
    nodeId: 'patji',
    zoneId: PUMPHOUSE_ID,
    timezone: TIMEZONE,
    firstRealReading: { at: FIRST_REAL_READING_AT, temperature: 4 },
    ...overrides,
  };
}

describe('buildOutageStalePeriods', () => {
  it('writes the outage night as a period per owned role, stale once its readings are too old', () => {
    const outage = findOutage(NOW, TIMEZONE);
    const seeded = buildOutageStalePeriods({
      probes: [probe()],
      zones: [PUMPHOUSE],
      now: NOW,
    });
    const startedAt = new Date(outage.from.getTime() + TWO_MINUTES_MS);
    assert.equal(seeded.until.getTime(), FIRST_REAL_READING_AT.getTime());
    assert.deepEqual(seeded.periods, [
      {
        zoneId: PUMPHOUSE_ID,
        role: 'heater',
        policy: 'on',
        startedAt,
        endedAt: outage.until,
      },
      {
        zoneId: PUMPHOUSE_ID,
        role: 'heat_tape',
        policy: 'hold',
        startedAt,
        endedAt: outage.until,
      },
    ]);
  });

  it("writes none when another node's probes kept the zone's readings fresh", () => {
    const seeded = buildOutageStalePeriods({
      probes: [probe(), probe({ nodeId: 'zz-second' })],
      zones: [PUMPHOUSE],
      now: NOW,
    });
    assert.equal(seeded, null);
  });

  it('writes none for a node with no zone', () => {
    const seeded = buildOutageStalePeriods({
      probes: [probe({ zoneId: null })],
      zones: [PUMPHOUSE],
      now: NOW,
    });
    assert.equal(seeded, null);
  });

  it('writes none when real readings began before the outage night ended', () => {
    const seeded = buildOutageStalePeriods({
      probes: [
        probe({
          firstRealReading: {
            at: new Date('2026-10-01T00:00:00Z'),
            temperature: 4,
          },
        }),
      ],
      zones: [PUMPHOUSE],
      now: NOW,
    });
    assert.equal(seeded, null);
  });
});

describe('buildReplaceStalePeriodsSql', () => {
  it('replaces only the periods inside the seeded stretch, in one transaction', () => {
    const statements = buildReplaceStalePeriodsSql({
      zoneId: PUMPHOUSE_ID,
      from: new Date('2026-10-24T06:00:00Z'),
      until: FIRST_REAL_READING_AT,
      periods: [],
    }).split('\n');
    assert.deepEqual(statements, [
      'begin;',
      `delete from stale_sensor_periods where zone_id = '${PUMPHOUSE_ID}'` +
        ` and started_at >= '2026-10-24T06:00:00.000Z'::timestamptz` +
        ` and started_at < '2026-11-23T20:00:00.000Z'::timestamptz;`,
      'commit;',
    ]);
  });
});
