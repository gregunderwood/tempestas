import type { DataSource } from 'typeorm';
import {
  AddNodeConfigurations1796083200000,
  AddNodeUpdates1795546658688,
  AddPinTransitions1789170000000,
  AddSensorCalibrations1797909521564,
  AddStaleSensorPeriods1795905221325,
  AddWaitingBoxes1798354287919,
  AddZoneRuleChanges1798600000000,
  InitialSchema1788917132521,
} from '..';

export const ZONE_ID = '00000000-0000-4000-8000-000000000001';
export const NODE_ID = '00000000-0000-4000-8000-000000000002';
export const DEVICE_ID = '00000000-0000-4000-8000-000000000003';
const READING_ID = '00000000-0000-4000-8000-000000000004';
const PIN_TRANSITION_ID = '00000000-0000-4000-8000-000000000005';
const NODE_UPDATE_ID = '00000000-0000-4000-8000-000000000006';
const STALE_SENSOR_PERIOD_ID = '00000000-0000-4000-8000-000000000007';
export const NODE_CONFIGURATION_ID = '00000000-0000-4000-8000-000000000008';
const SENSOR_CALIBRATION_ID = '00000000-0000-4000-8000-000000000009';
const SENSOR_CALIBRATION_CHANGE_ID = '00000000-0000-4000-8000-00000000000a';
const WAITING_BOX_ID = '00000000-0000-4000-8000-00000000000b';
const ZONE_RULE_CHANGE_ID = '00000000-0000-4000-8000-00000000000c';

// The greenhouse as it was before the CO2 dead band, so every later down can still express it.
const GREENHOUSE_RULES_BEFORE_DEAD_BAND = {
  enabledRoles: ['lights', 'co2_generator', 'exhaust_fan'],
  sensorPolicy: { default: { source: 'zone-average', maxAgeMs: 120_000 } },
  thresholds: {
    startTime: '06:00',
    endTime: '22:00',
    lightsOnTemp: 18,
    lightsOffTemp: 24,
    co2OffTemp: 28,
    co2NightOnTemp: 8,
    exhaustOnTemp: 30,
    exhaustOffTemp: 27,
    co2ThresholdPpm: 1500,
  },
  timezone: 'America/Edmonton',
};

export interface Statement {
  sql: string;
  parameters: unknown[];
}

// One row per table: the dump compares rows in storage order, which an UPDATE of several can shuffle.
export const ROWS_ADDED_AFTER = new Map<string, Statement[]>([
  [
    InitialSchema1788917132521.name,
    [
      {
        sql: `INSERT INTO zones (id, slug, display_name, rules_config) VALUES ($1, $2, $3, $4)`,
        parameters: [
          ZONE_ID,
          'greenhouse',
          'Greenhouse',
          GREENHOUSE_RULES_BEFORE_DEAD_BAND,
        ],
      },
      {
        sql: `INSERT INTO nodes (id, slug, display_name, kind, status, capabilities, agent_version, zone_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        parameters: [
          NODE_ID,
          'elantris',
          'Elantris',
          'rpi',
          'admitted',
          { contractVersion: 1 },
          '1.0.0',
          ZONE_ID,
        ],
      },
      {
        sql: `INSERT INTO devices (id, node_id, zone_id, name, gpio, role) VALUES ($1, $2, $3, $4, $5, $6)`,
        parameters: [
          DEVICE_ID,
          NODE_ID,
          ZONE_ID,
          "Greg's bench lights",
          16,
          'lights',
        ],
      },
      {
        sql: `INSERT INTO sensor_readings (id, node_id, sensor_id, temperature, humidity, co2, node_seq, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        parameters: [
          READING_ID,
          NODE_ID,
          'scd4x-0',
          21.5,
          55,
          1200,
          1,
          '2026-01-10T12:00:00Z',
        ],
      },
    ],
  ],
  [
    AddPinTransitions1789170000000.name,
    [
      {
        sql: `INSERT INTO pin_transitions (id, node_id, pin, level, known, energised, device_id, role, reason, observed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        parameters: [
          PIN_TRANSITION_ID,
          'elantris',
          16,
          1,
          true,
          true,
          DEVICE_ID,
          'lights',
          'rules',
          '2026-01-10T12:00:00Z',
        ],
      },
    ],
  ],
  [
    AddNodeUpdates1795546658688.name,
    [
      {
        sql: `INSERT INTO node_updates (id, node_id, app, from_version, to_version, is_roll_back, last_state, outcome, started_at, last_heard_at, finished_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        parameters: [
          NODE_UPDATE_ID,
          NODE_ID,
          'agent-linux',
          '1.1.0',
          '1.1.1',
          false,
          'healthy',
          'healthy',
          '2026-11-24T12:00:00Z',
          '2026-11-24T12:01:00Z',
          '2026-11-24T12:01:00Z',
        ],
      },
    ],
  ],
  [
    AddStaleSensorPeriods1795905221325.name,
    [
      {
        sql: `INSERT INTO stale_sensor_periods (id, zone_id, role, policy, started_at, ended_at)
                VALUES ($1, $2, $3, $4, $5, $6)`,
        parameters: [
          STALE_SENSOR_PERIOD_ID,
          ZONE_ID,
          'co2_generator',
          'hold',
          '2026-11-27T02:00:00Z',
          '2026-11-27T04:30:00Z',
        ],
      },
    ],
  ],
  [
    AddNodeConfigurations1796083200000.name,
    [
      {
        sql: `INSERT INTO node_configurations (id, node_id, revision, sensor, lines, outcome, reason, refused_pins, sent_at, answered_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        parameters: [
          NODE_CONFIGURATION_ID,
          NODE_ID,
          1,
          { kind: 'scd4x', sampleIntervalS: 10 },
          JSON.stringify([{ pin: 16, failsafe: 1 }]),
          'refused',
          'it names pins this node will not claim',
          JSON.stringify([{ pin: 3, reason: 'BCM 3: it carries the I2C bus' }]),
          '2026-12-01T12:00:00Z',
          '2026-12-01T12:00:01Z',
        ],
      },
    ],
  ],
  [
    AddSensorCalibrations1797909521564.name,
    [
      {
        sql: `INSERT INTO sensor_calibrations (id, node_id, sensor_id, metric, additive_offset, method, set_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        parameters: [
          SENSOR_CALIBRATION_ID,
          NODE_ID,
          'scd4x-0',
          'temperature',
          -0.33,
          'same-medium',
          '2026-12-21T12:00:00Z',
        ],
      },
      {
        sql: `INSERT INTO sensor_calibration_changes (id, node_id, sensor_id, metric, old_offset, new_offset, method, changed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        parameters: [
          SENSOR_CALIBRATION_CHANGE_ID,
          NODE_ID,
          'scd4x-0',
          'temperature',
          null,
          -0.33,
          'same-medium',
          '2026-12-21T12:00:00Z',
        ],
      },
    ],
  ],
  [
    AddWaitingBoxes1798354287919.name,
    [
      {
        sql: `INSERT INTO waiting_boxes (id, name, kind, code_hash, created_at, expires_at)
                VALUES ($1, $2, $3, $4, $5, $6)`,
        parameters: [
          WAITING_BOX_ID,
          'bench-box',
          'agent',
          'a-digest',
          '2026-12-27T12:00:00Z',
          '2026-12-27T12:15:00Z',
        ],
      },
    ],
  ],
  [
    AddZoneRuleChanges1798600000000.name,
    [
      {
        sql: `INSERT INTO zone_rule_changes (id, zone_id, template, rules_config_before, rules_config_after, changed_from, changed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        parameters: [
          ZONE_RULE_CHANGE_ID,
          ZONE_ID,
          'frost-protection',
          {
            enabledRoles: [],
            sensorPolicy: { default: { source: 'mean' } },
            rules: {},
            timezone: 'America/Vancouver',
          },
          {
            enabledRoles: ['heater', 'heat_tape'],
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
          },
          '192.168.10.20',
          '2026-12-27T12:00:00Z',
        ],
      },
    ],
  ],
]);

export async function runStatements(
  statements: Statement[],
  source: DataSource,
) {
  for (const { sql, parameters } of statements) {
    await source.query(sql, parameters);
  }
}

export async function addRowsAfter(migrationName: string, source: DataSource) {
  await runStatements(ROWS_ADDED_AFTER.get(migrationName) ?? [], source);
}
