import { HttpErrorResponse } from '@angular/common/http';
import {
  ApiErrorCode,
  DeviceRole,
  NodeStatus,
  type Device,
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
  readRolesLeftWithNoSensorRefusal,
} from './zone-departure';

const REPORTED_AT = '2026-11-20T21:13:00.000Z';
const PROBE = 'probe-1';

function nodeInPumphouse(slug: string, overrides: Partial<Node> = {}): Node {
  return {
    id: `id-${slug}`,
    slug,
    zoneId: PUMPHOUSE.id,
    status: NodeStatus.Admitted,
    latestReadingAt: REPORTED_AT,
    deviceCount: 0,
    capabilities: { sensors: [{ sensorId: PROBE }] },
    ...overrides,
  } as Node;
}

function relayInPumphouse(
  role: DeviceRole,
  overrides: Partial<Device> = {},
): Device {
  return {
    id: `relay-${role}`,
    zoneId: PUMPHOUSE.id,
    role,
    rulesEnabled: true,
    ...overrides,
  } as Device;
}

const PUMPHOUSE_RELAYS = [
  relayInPumphouse(DeviceRole.Heater),
  relayInPumphouse(DeviceRole.HeatTape),
];

function membersOf(nodes: Node[], devices: Device[] = PUMPHOUSE_RELAYS) {
  return { nodes, devices };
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
    expect(
      findRolesLeftWithNoSensor(simPi, PUMPHOUSE, membersOf([simPi])),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('names none while another node in the zone still reports', () => {
    const patji = nodeInPumphouse('patji');

    expect(
      findRolesLeftWithNoSensor(simPi, PUMPHOUSE, membersOf([simPi, patji])),
    ).toEqual([]);
  });

  it('counts a node that went quiet long ago, since its old readings make the role stale, not sensorless', () => {
    const quietPatji = nodeInPumphouse('patji', {
      latestReadingAt: '2026-01-01T00:00:00.000Z',
    });

    expect(
      findRolesLeftWithNoSensor(
        simPi,
        PUMPHOUSE,
        membersOf([simPi, quietPatji]),
      ),
    ).toEqual([]);
  });

  it('does not count a node that has never reported, or is not admitted, or is in another zone', () => {
    const others = [
      nodeInPumphouse('silent', { latestReadingAt: null }),
      nodeInPumphouse('waiting', { status: NodeStatus.Pending }),
      nodeInPumphouse('elsewhere', { zoneId: 'z-green' }),
    ];

    expect(
      findRolesLeftWithNoSensor(
        simPi,
        PUMPHOUSE,
        membersOf([simPi, ...others]),
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('warns for a moving node whose readings the web has not seen yet, since the zone may already read them', () => {
    const justAdmittedPi = nodeInPumphouse('sim-pi', { latestReadingAt: null });

    expect(
      findRolesLeftWithNoSensor(
        justAdmittedPi,
        PUMPHOUSE,
        membersOf([justAdmittedPi]),
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('names none when the moving node is not admitted, since its readings are dropped', () => {
    const pendingPi = nodeInPumphouse('sim-pi', {
      status: NodeStatus.Pending,
    });

    expect(
      findRolesLeftWithNoSensor(pendingPi, PUMPHOUSE, membersOf([pendingPi])),
    ).toEqual([]);
  });

  it('counts only the node a role reads by name', () => {
    const patji = nodeInPumphouse('patji');

    expect(
      findRolesLeftWithNoSensor(
        simPi,
        pumphouseReadingFrom('node:sim-pi'),
        membersOf([simPi, patji]),
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
    expect(
      findRolesLeftWithNoSensor(
        simPi,
        pumphouseReadingFrom('sensor:patji/probe-1'),
        membersOf([simPi, patji]),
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
      findRolesLeftWithNoSensor(
        simPi,
        heaterReadsSimPi,
        membersOf([simPi, patji]),
      ),
    ).toEqual([DeviceRole.Heater]);
  });

  it('leaves out a role that drives nothing, with no relay of its own in the zone that rules switch', () => {
    const relays = [
      relayInPumphouse(DeviceRole.Heater, { rulesEnabled: false }),
      relayInPumphouse(DeviceRole.HeatTape, { zoneId: 'z-green' }),
    ];

    expect(
      findRolesLeftWithNoSensor(simPi, PUMPHOUSE, membersOf([simPi], relays)),
    ).toEqual([]);
  });

  it('counts the moving node for any sensor key of its own, declared or not, since it may have reported from it', () => {
    expect(
      findRolesLeftWithNoSensor(
        simPi,
        pumphouseReadingFrom('sensor:sim-pi/old-probe'),
        membersOf([simPi]),
      ),
    ).toEqual([DeviceRole.Heater, DeviceRole.HeatTape]);
  });

  it('ignores a role with a rule that the zone does not own', () => {
    const ownsNothing: Zone = {
      ...PUMPHOUSE,
      rulesConfig: { ...PUMPHOUSE.rulesConfig, enabledRoles: [] },
    };

    expect(
      findRolesLeftWithNoSensor(simPi, ownsNothing, membersOf([simPi])),
    ).toEqual([]);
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
      'Pumphouse\'s Heater and Heat tape will be left with no sensor. They will each do what their "If its sensors go quiet" setting says, and the banner will stay up until the zone has a sensor again.',
    );
  });

  it('speaks of one role in the singular', () => {
    expect(
      describeRolesLeftWithNoSensor('Pumphouse', [DeviceRole.Heater]),
    ).toBe(
      'Pumphouse\'s Heater will be left with no sensor. It will do what its "If its sensors go quiet" setting says, and the banner will stay up until the zone has a sensor again.',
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

describe('readRolesLeftWithNoSensorRefusal', () => {
  const refusal = {
    zoneId: PUMPHOUSE.id,
    zoneName: 'Pumphouse',
    roles: [DeviceRole.Heater],
  };

  it("reads the zone and roles from the server's refusal", () => {
    const error = new HttpErrorResponse({
      status: 409,
      error: {
        code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
        message: 'refused',
        details: refusal,
      },
    });

    expect(readRolesLeftWithNoSensorRefusal(error)).toEqual(refusal);
  });

  it('reads nothing from any other failure', () => {
    const error = new HttpErrorResponse({
      status: 409,
      error: { code: ApiErrorCode.ControllerIsFollower, message: 'follower' },
    });

    expect(readRolesLeftWithNoSensorRefusal(error)).toBeNull();
    expect(readRolesLeftWithNoSensorRefusal(new Error('boom'))).toBeNull();
  });
});
