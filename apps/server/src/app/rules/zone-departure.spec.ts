import { DeviceRole, type ZoneRulesConfig } from '@tempestas/domain';
import type { NodeSample } from './climate-resolver';
import { findRolesLeftWithNoSensor } from './zone-departure';

const OBSERVED_AT = new Date('2026-11-20T21:13:00.000Z');

const PUMPHOUSE_RULES: ZoneRulesConfig = {
  enabledRoles: [DeviceRole.Heater, DeviceRole.HeatTape],
  sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
  rules: {
    heater: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 2,
      offAtC: 5,
      onStale: 'on',
    },
    heat_tape: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 4,
      offAtC: 6,
      onStale: 'on',
    },
  },
  timezone: 'America/Vancouver',
};

function sampleFrom(nodeId: string, sensorId = 'probe-1'): NodeSample {
  return {
    nodeId,
    sensorId,
    temperatureC: 3,
    co2Ppm: null,
    observedAt: OBSERVED_AT,
  };
}

const BOTH_DRIVEN = [DeviceRole.Heater, DeviceRole.HeatTape];

describe('findRolesLeftWithNoSensor', () => {
  it("names every driven owned role when the moving node is the zone's only candidate", () => {
    expect(
      findRolesLeftWithNoSensor({
        config: PUMPHOUSE_RULES,
        samples: [sampleFrom('sim-pi')],
        movingNodeSlug: 'sim-pi',
        drivenRoles: BOTH_DRIVEN,
      }),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('names none while another node in the zone still has a reading, however old', () => {
    expect(
      findRolesLeftWithNoSensor({
        config: PUMPHOUSE_RULES,
        samples: [sampleFrom('sim-pi'), sampleFrom('patji')],
        movingNodeSlug: 'sim-pi',
        drivenRoles: BOTH_DRIVEN,
      }),
    ).toEqual([]);
  });

  it('names none for a role the moving node does not feed, since the move changes nothing for it', () => {
    expect(
      findRolesLeftWithNoSensor({
        config: PUMPHOUSE_RULES,
        samples: [],
        movingNodeSlug: 'sim-pi',
        drivenRoles: BOTH_DRIVEN,
      }),
    ).toEqual([]);
  });

  it('leaves out a role with no relay under rules', () => {
    expect(
      findRolesLeftWithNoSensor({
        config: PUMPHOUSE_RULES,
        samples: [sampleFrom('sim-pi')],
        movingNodeSlug: 'sim-pi',
        drivenRoles: [DeviceRole.HeatTape],
      }),
    ).toEqual([DeviceRole.HeatTape]);
  });

  it("reads each role's source as the engine does, so a source naming another node is unaffected", () => {
    const heaterReadsPatji: ZoneRulesConfig = {
      ...PUMPHOUSE_RULES,
      rules: {
        ...PUMPHOUSE_RULES.rules,
        heater: {
          kind: 'thermostat',
          mode: 'heat',
          onAtC: 2,
          offAtC: 5,
          onStale: 'on',
          sensor: { source: 'sensor:patji/probe-1' },
        },
      },
    };

    expect(
      findRolesLeftWithNoSensor({
        config: heaterReadsPatji,
        samples: [sampleFrom('sim-pi'), sampleFrom('patji')],
        movingNodeSlug: 'sim-pi',
        drivenRoles: BOTH_DRIVEN,
      }),
    ).toEqual([]);
  });
});
