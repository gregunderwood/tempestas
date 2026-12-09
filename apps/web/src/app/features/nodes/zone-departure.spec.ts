import {
  DeviceRole,
  NodeStatus,
  type Node,
  type SensorSource,
  type Zone,
} from '@tempestas/domain';
import { PUMPHOUSE } from '../zones/zone-fixtures';
import {
  describeRelaysStaying,
  describeRolesLeftWithNoSensor,
  findRolesLeftWithNoSensor,
  labelSensorLossAcceptance,
} from './zone-departure';

const REPORTED_AT = '2026-11-20T21:13:00.000Z';

function nodeInPumphouse(slug: string, overrides: Partial<Node> = {}): Node {
  return {
    id: `id-${slug}`,
    slug,
    zoneId: PUMPHOUSE.id,
    status: NodeStatus.Admitted,
    latestReadingAt: REPORTED_AT,
    deviceCount: 0,
    ...overrides,
  } as Node;
}

function pumphouseReadingFrom(source: SensorSource): Zone {
  return {
    ...PUMPHOUSE,
    rulesConfig: {
      ...PUMPHOUSE.rulesConfig,
      sensorPolicy: { default: { source, maxAgeMs: 120_000 } },
    },
  };
}

describe('findRolesLeftWithNoSensor', () => {
  const simPi = nodeInPumphouse('sim-pi');

  it("names every owned role when the node is the zone's only reporting node", () => {
    expect(findRolesLeftWithNoSensor(simPi, [simPi], PUMPHOUSE)).toEqual([
      DeviceRole.Heater,
      DeviceRole.HeatTape,
    ]);
  });

  it('names none while another node in the zone still reports', () => {
    const patji = nodeInPumphouse('patji');

    expect(findRolesLeftWithNoSensor(simPi, [simPi, patji], PUMPHOUSE)).toEqual(
      [],
    );
  });

  it('counts a node that went quiet long ago, since its old readings make the role stale, not sensorless', () => {
    const quietPatji = nodeInPumphouse('patji', {
      latestReadingAt: '2026-01-01T00:00:00.000Z',
    });

    expect(
      findRolesLeftWithNoSensor(simPi, [simPi, quietPatji], PUMPHOUSE),
    ).toEqual([]);
  });

  it('does not count a node that has never reported, or is not admitted, or is in another zone', () => {
    const others = [
      nodeInPumphouse('silent', { latestReadingAt: null }),
      nodeInPumphouse('waiting', { status: NodeStatus.Pending }),
      nodeInPumphouse('elsewhere', { zoneId: 'z-green' }),
    ];

    expect(
      findRolesLeftWithNoSensor(simPi, [simPi, ...others], PUMPHOUSE),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('names none when the moving node feeds nothing itself', () => {
    const silentPi = nodeInPumphouse('sim-pi', { latestReadingAt: null });

    expect(findRolesLeftWithNoSensor(silentPi, [silentPi], PUMPHOUSE)).toEqual(
      [],
    );
  });

  it('counts only the node a role reads by name', () => {
    const patji = nodeInPumphouse('patji');

    expect(
      findRolesLeftWithNoSensor(
        simPi,
        [simPi, patji],
        pumphouseReadingFrom('node:sim-pi'),
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
    expect(
      findRolesLeftWithNoSensor(
        simPi,
        [simPi, patji],
        pumphouseReadingFrom('sensor:patji/probe-1'),
      ),
    ).toEqual([]);
  });

  it("reads a role's own sensor policy over the zone's", () => {
    const patji = nodeInPumphouse('patji');
    const heaterReadsSimPi: Zone = {
      ...PUMPHOUSE,
      rulesConfig: {
        ...PUMPHOUSE.rulesConfig,
        rules: {
          ...PUMPHOUSE.rulesConfig.rules,
          heater: {
            kind: 'thermostat',
            mode: 'heat',
            onAtC: 2,
            offAtC: 5,
            onStale: 'on',
            sensor: { source: 'sensor:sim-pi/probe-1' },
          },
        },
      },
    };

    expect(
      findRolesLeftWithNoSensor(simPi, [simPi, patji], heaterReadsSimPi),
    ).toEqual([DeviceRole.Heater]);
  });

  it('ignores a role with a rule that the zone does not own', () => {
    const ownsNothing: Zone = {
      ...PUMPHOUSE,
      rulesConfig: { ...PUMPHOUSE.rulesConfig, enabledRoles: [] },
    };

    expect(findRolesLeftWithNoSensor(simPi, [simPi], ownsNothing)).toEqual([]);
  });
});

describe('describeRolesLeftWithNoSensor', () => {
  it('says the roles will hold their state, with no quiet-sensor setting applying', () => {
    expect(
      describeRolesLeftWithNoSensor('Pumphouse', [
        DeviceRole.Heater,
        DeviceRole.HeatTape,
      ]),
    ).toBe(
      'Pumphouse\'s Heater and Heat tape will be left with no sensor. They will hold whatever state they are in, and their "If its sensors go quiet" setting will not apply.',
    );
  });

  it('speaks of one role in the singular', () => {
    expect(
      describeRolesLeftWithNoSensor('Pumphouse', [DeviceRole.Heater]),
    ).toBe(
      'Pumphouse\'s Heater will be left with no sensor. It will hold whatever state it is in, and its "If its sensors go quiet" setting will not apply.',
    );
  });
});

describe('labelSensorLossAcceptance', () => {
  it('names the roles a person agrees to leave with no sensor', () => {
    expect(
      labelSensorLossAcceptance([DeviceRole.Heater, DeviceRole.HeatTape]),
    ).toBe('Leave Heater and Heat tape with no sensor');
  });
});

describe('describeRelaysStaying', () => {
  it('says the relays stay where they are', () => {
    expect(
      describeRelaysStaying(nodeInPumphouse('sim-pi', { deviceCount: 2 })),
    ).toBe(
      'Its relays do not move with it: each stays in the zone it is in now.',
    );
  });

  it('says nothing for a node with no relays', () => {
    expect(describeRelaysStaying(nodeInPumphouse('sim-pi'))).toBeNull();
  });
});
