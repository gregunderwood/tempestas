import {
  AddBoardSettings1798700000000,
  AddCo2DeadBand1789087500000,
  AddDeviceInputBtuPerHour1795488489699,
  AddNodeConfigurations1796083200000,
  AddNodeDeadMan1798344765354,
  AddNodeUpdates1795546658688,
  AddNodeUpdatesThrough1796767269567,
  AddHeatingRoles1794976900000,
  AddNodeAgentName1795330000000,
  AddNodeBootId1788923106173,
  AddPicoNodeKind1795220722652,
  AddPinTransitions1789170000000,
  AddSensorCalibrations1797909521564,
  AddStaleSensorPeriods1795905221325,
  AddWaitingBoxes1798354287919,
  AddWaitingBoxReplacesNode1798521600000,
  AddZoneRuleChanges1798600000000,
  HumidityIsOptional1794977000000,
  InitialSchema1788917132521,
  RenameWaitingBoxesToWaitingMachines1798800000000,
  RuleKindsPerRole1794975900000,
  ScopeReadingDedupeToBoot1788925934987,
} from '..';
import {
  DEVICE_ID,
  NODE_CONFIGURATION_ID,
  NODE_ID,
  ZONE_ID,
  type Statement,
} from './rows-added-after';

export type RevertOverNewRows =
  { outcome: 'reverts' } | { outcome: 'refuses'; namingThem: RegExp };

export interface RowsOnlyNewCodeWrites {
  statements: Statement[];
  revert: RevertOverNewRows;
}

const REVERTS: RevertOverNewRows = { outcome: 'reverts' };

const PUMPHOUSE_RULES = {
  enabledRoles: ['heater', 'heat_tape'],
  sensorPolicy: { default: { source: 'zone-average', maxAgeMs: 600_000 } },
  rules: {
    heater: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 3,
      offAtC: 6,
      onStale: 'on',
    },
  },
  timezone: 'America/Edmonton',
};

export const ROWS_ONLY_NEW_CODE_WRITES = new Map<string, RowsOnlyNewCodeWrites>(
  [
    [
      InitialSchema1788917132521.name,
      {
        statements: [
          {
            sql: `INSERT INTO zones (slug, display_name, rules_config) VALUES ($1, $2, $3)`,
            parameters: ['bench', 'Bench', {}],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddNodeBootId1788923106173.name,
      {
        statements: [
          {
            sql: `UPDATE nodes SET boot_id = $1 WHERE id = $2`,
            parameters: ['boot-2', NODE_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      ScopeReadingDedupeToBoot1788925934987.name,
      {
        statements: [
          {
            sql: `INSERT INTO sensor_readings (node_id, sensor_id, temperature, humidity, node_seq, boot_id)
                    VALUES ($1, $2, $3, $4, $5, $6)`,
            parameters: [NODE_ID, 'scd4x-0', 20, 50, 1, 'boot-2'],
          },
        ],
        revert: {
          outcome: 'refuses',
          namingThem: /Sequence numbers repeated: 1\./,
        },
      },
    ],
    [
      AddCo2DeadBand1789087500000.name,
      {
        statements: [
          {
            sql: `UPDATE zones SET rules_config = jsonb_set(jsonb_set(rules_config,
                    '{thresholds,co2OnPpm}', '1300'), '{thresholds,co2OffPpm}', '1600')
                  WHERE id = $1`,
            parameters: [ZONE_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddPinTransitions1789170000000.name,
      {
        statements: [
          {
            sql: `INSERT INTO pin_transitions (node_id, pin, known, reason, observed_at)
                    VALUES ($1, $2, $3, $4, $5)`,
            parameters: ['elantris', 20, true, 'boot', '2026-01-11T00:00:00Z'],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      RuleKindsPerRole1794975900000.name,
      {
        statements: [
          {
            sql: `INSERT INTO zones (slug, display_name, rules_config) VALUES ($1, $2, $3)`,
            parameters: ['pumphouse', 'Pumphouse', PUMPHOUSE_RULES],
          },
        ],
        revert: { outcome: 'refuses', namingThem: /Zone "pumphouse"/ },
      },
    ],
    [
      AddHeatingRoles1794976900000.name,
      {
        statements: [
          {
            sql: `INSERT INTO devices (node_id, zone_id, name, gpio, role) VALUES ($1, $2, $3, $4, $5)`,
            parameters: [NODE_ID, ZONE_ID, 'Pumphouse heater', 20, 'heater'],
          },
        ],
        revert: { outcome: 'refuses', namingThem: /Pumphouse heater/ },
      },
    ],
    [
      HumidityIsOptional1794977000000.name,
      {
        statements: [
          {
            sql: `INSERT INTO sensor_readings (node_id, sensor_id, temperature, humidity, node_seq, boot_id)
                    VALUES ($1, $2, $3, NULL, $4, $5)`,
            parameters: [NODE_ID, 'ds18b20-0', 2.5, 1, 'boot-1'],
          },
        ],
        revert: {
          outcome: 'refuses',
          namingThem: /Readings without humidity: 1\./,
        },
      },
    ],
    [
      AddPicoNodeKind1795220722652.name,
      {
        statements: [
          {
            sql: `INSERT INTO nodes (slug, display_name, kind, capabilities) VALUES ($1, $2, $3, $4)`,
            parameters: ['braize', 'Braize', 'pico', { contractVersion: 1 }],
          },
        ],
        revert: { outcome: 'refuses', namingThem: /braize/ },
      },
    ],
    [
      AddNodeAgentName1795330000000.name,
      {
        statements: [
          {
            sql: `UPDATE nodes SET agent_name = $1 WHERE id = $2`,
            parameters: ['agent-linux', NODE_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddDeviceInputBtuPerHour1795488489699.name,
      {
        statements: [
          {
            sql: `UPDATE devices SET input_btu_per_hour = $1 WHERE id = $2`,
            parameters: [40_000, DEVICE_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddNodeUpdates1795546658688.name,
      {
        statements: [
          {
            sql: `INSERT INTO node_updates (id, node_id, app, to_version, is_roll_back, outcome, started_at, last_heard_at)
                    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $6)`,
            parameters: [
              NODE_ID,
              'agent-linux',
              '1.1.2',
              false,
              'in-progress',
              '2026-11-24T13:00:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddStaleSensorPeriods1795905221325.name,
      {
        statements: [
          {
            sql: `INSERT INTO stale_sensor_periods (zone_id, role, policy, started_at)
                    VALUES ($1, $2, $3, $4)`,
            parameters: [
              ZONE_ID,
              'co2_generator',
              'hold',
              '2026-11-28T02:00:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddNodeConfigurations1796083200000.name,
      {
        statements: [
          {
            sql: `UPDATE devices SET on_when_cut_off = $1 WHERE id = $2`,
            parameters: [false, DEVICE_ID],
          },
          {
            sql: `UPDATE nodes SET sensor_settings = $1, takes_config = $2, config_revision = $3, settings_problem = $4, config_id = $6 WHERE id = $5`,
            parameters: [
              { kind: 'scd4x', sampleIntervalS: 10 },
              true,
              2,
              "could not claim the saved settings' lines, so it started bare",
              NODE_ID,
              NODE_CONFIGURATION_ID,
            ],
          },
          {
            sql: `INSERT INTO node_configurations (id, node_id, revision, sensor, lines, outcome, refused_pins, sent_at)
                    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)`,
            parameters: [
              NODE_ID,
              2,
              { kind: 'none' },
              '[]',
              'sent',
              '[]',
              '2026-12-01T12:05:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddNodeUpdatesThrough1796767269567.name,
      {
        statements: [
          {
            sql: `UPDATE nodes SET updates_through = $1 WHERE id = $2`,
            parameters: ['apt', NODE_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddSensorCalibrations1797909521564.name,
      {
        statements: [
          {
            sql: `INSERT INTO sensor_calibrations (node_id, sensor_id, metric, additive_offset, method, set_at)
                    VALUES ($1, $2, $3, $4, $5, $6)`,
            parameters: [
              NODE_ID,
              'scd4x-0',
              'co2',
              -40,
              'by-hand',
              '2026-12-21T13:00:00Z',
            ],
          },
          {
            sql: `INSERT INTO sensor_calibration_changes (node_id, sensor_id, metric, old_offset, new_offset, method, changed_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            parameters: [
              NODE_ID,
              'scd4x-0',
              'co2',
              null,
              -40,
              'by-hand',
              '2026-12-21T13:00:00Z',
            ],
          },
          {
            sql: `INSERT INTO sensor_readings (node_id, sensor_id, temperature, humidity, co2, raw_temperature, raw_humidity, raw_co2, node_seq, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            parameters: [
              NODE_ID,
              'scd4x-0',
              21.17,
              55,
              1160,
              21.5,
              55,
              1200,
              2,
              '2026-12-21T13:00:10Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddZoneRuleChanges1798600000000.name,
      {
        statements: [
          {
            sql: `INSERT INTO zone_rule_changes (zone_id, template, rules_config_before, rules_config_after, changed_from, changed_at)
                    VALUES ($1, $2, $3, $4, $5, $6)`,
            parameters: [
              ZONE_ID,
              'greenhouse-co2',
              { enabledRoles: [] },
              { enabledRoles: ['co2_generator'] },
              '::1',
              '2026-12-27T13:00:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddNodeDeadMan1798344765354.name,
      {
        statements: [
          {
            sql: `UPDATE nodes SET dead_man_s = $1, running_dead_man_s = $2 WHERE id = $3`,
            parameters: [600, 45.5, NODE_ID],
          },
          {
            sql: `UPDATE node_configurations SET dead_man_s = $1 WHERE id = $2`,
            parameters: [600, NODE_CONFIGURATION_ID],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddWaitingBoxes1798354287919.name,
      {
        statements: [
          {
            sql: `INSERT INTO waiting_boxes (name, kind, created_at, expires_at, code_used_at, login_made_at)
                    VALUES ($1, $2, $3, $4, $5, $5)`,
            parameters: [
              'joined-box',
              'agent',
              '2026-12-27T12:00:00Z',
              '2026-12-27T12:15:00Z',
              '2026-12-27T12:05:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddWaitingBoxReplacesNode1798521600000.name,
      {
        statements: [
          {
            sql: `INSERT INTO waiting_boxes (name, kind, created_at, expires_at, replaces_node)
                    VALUES ($1, $2, $3, $4, true)`,
            parameters: [
              'reflashed-box',
              'agent',
              '2026-12-28T12:00:00Z',
              '2026-12-28T12:15:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      AddBoardSettings1798700000000.name,
      {
        statements: [
          {
            sql: `UPDATE nodes SET board_settings = $1, board = $2 WHERE id = $3`,
            parameters: [
              { isI2cOn: true, oneWirePin: 17 },
              { model: 'Raspberry Pi Zero W Rev 1.1', takesSettings: true },
              NODE_ID,
            ],
          },
          {
            sql: `UPDATE node_configurations SET board_settings = $1 WHERE id = $2`,
            parameters: [
              { isI2cOn: true, oneWirePin: 17 },
              NODE_CONFIGURATION_ID,
            ],
          },
          {
            sql: `INSERT INTO node_reboots (id, node_id, ordered_at, host_boot_id_before)
                    VALUES (gen_random_uuid(), $1, $2, $3)`,
            parameters: [NODE_ID, '2026-12-26T12:00:00Z', 'host-boot-1'],
          },
        ],
        revert: REVERTS,
      },
    ],
    [
      RenameWaitingBoxesToWaitingMachines1798800000000.name,
      {
        statements: [
          {
            sql: `INSERT INTO waiting_machines (name, kind, created_at, expires_at)
                    VALUES ($1, $2, $3, $4)`,
            parameters: [
              'propagation-pi',
              'agent',
              '2026-12-29T12:00:00Z',
              '2026-12-29T12:15:00Z',
            ],
          },
        ],
        revert: REVERTS,
      },
    ],
  ],
);
