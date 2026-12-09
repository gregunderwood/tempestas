import type { Repository } from 'typeorm';
import {
  ApiErrorCode,
  DeviceRole,
  NodeStatus,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import type { DevicesService } from '../devices/devices.service';
import type { DeviceEntity } from '../devices/models';
import type { SensorReadingEntity } from '../readings/models';
import type { ZoneEntity } from '../zones/models';
import type { NodeEntity } from './models';
import { ZoneDepartureGuard } from './zone-departure-guard';

const OBSERVED_AT = '2026-11-20T21:13:00.000Z';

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

const PUMPHOUSE = {
  id: 'zone-pump',
  slug: 'pumphouse',
  displayName: 'Pumphouse',
  rulesConfig: PUMPHOUSE_RULES,
} as ZoneEntity;

const SIM_PI = {
  id: 'node-sim',
  slug: 'sim-pi',
  zoneId: PUMPHOUSE.id,
  status: NodeStatus.Admitted,
} as NodeEntity;

interface GuardSetting {
  reportingNodes?: string[];
  relays?: Partial<DeviceEntity>[];
}

function makeGuard({
  reportingNodes = ['sim-pi'],
  relays = [
    { role: DeviceRole.Heater, rulesEnabled: true },
    { role: DeviceRole.HeatTape, rulesEnabled: true },
  ],
}: GuardSetting = {}): ZoneDepartureGuard {
  const sampleRows = reportingNodes.map((slug) => ({
    slug,
    sensorId: 'probe-1',
    temperature: 3,
    co2: null,
    observedAt: OBSERVED_AT,
  }));
  const sampleQuery = {
    innerJoin: () => sampleQuery,
    select: () => sampleQuery,
    addSelect: () => sampleQuery,
    distinctOn: () => sampleQuery,
    where: () => sampleQuery,
    andWhere: () => sampleQuery,
    orderBy: () => sampleQuery,
    addOrderBy: () => sampleQuery,
    getRawMany: async () => sampleRows,
  };
  const zones = {
    findOne: async () => PUMPHOUSE,
  } as unknown as Repository<ZoneEntity>;
  const readings = {
    createQueryBuilder: () => sampleQuery,
  } as unknown as Repository<SensorReadingEntity>;
  const devices = {
    findByRoles: async () => relays,
  } as unknown as DevicesService;
  return new ZoneDepartureGuard(zones, readings, devices);
}

const REFUSED = {
  status: 409,
  response: {
    code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
    details: {
      zoneId: PUMPHOUSE.id,
      zoneName: 'Pumphouse',
      roles: [DeviceRole.Heater, DeviceRole.HeatTape],
    },
  },
};

describe('ZoneDepartureGuard', () => {
  it('lets a move through with no acknowledgement when it leaves no role without a sensor', async () => {
    const guard = makeGuard({ reportingNodes: ['sim-pi', 'patji'] });

    await expect(
      guard.assertAcknowledged(SIM_PI, undefined),
    ).resolves.toBeUndefined();
  });

  it('lets a move through when the acknowledgement names exactly the zone and roles', async () => {
    await expect(
      makeGuard().assertAcknowledged(SIM_PI, {
        zoneId: PUMPHOUSE.id,
        roles: [DeviceRole.HeatTape, DeviceRole.Heater],
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses with the zone and roles when nothing is acknowledged', async () => {
    await expect(
      makeGuard().assertAcknowledged(SIM_PI, undefined),
    ).rejects.toMatchObject(REFUSED);
  });

  it('refuses an acknowledgement that misses a role', async () => {
    await expect(
      makeGuard().assertAcknowledged(SIM_PI, {
        zoneId: PUMPHOUSE.id,
        roles: [DeviceRole.Heater],
      }),
    ).rejects.toMatchObject(REFUSED);
  });

  it('refuses an acknowledgement that names more roles than are left', async () => {
    const guard = makeGuard({
      relays: [{ role: DeviceRole.Heater, rulesEnabled: true }],
    });

    await expect(
      guard.assertAcknowledged(SIM_PI, {
        zoneId: PUMPHOUSE.id,
        roles: [DeviceRole.Heater, DeviceRole.HeatTape],
      }),
    ).rejects.toMatchObject({
      response: {
        code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
        details: { roles: [DeviceRole.Heater] },
      },
    });
  });

  it('refuses an acknowledgement given for another zone', async () => {
    await expect(
      makeGuard().assertAcknowledged(SIM_PI, {
        zoneId: 'zone-green',
        roles: [DeviceRole.Heater, DeviceRole.HeatTape],
      }),
    ).rejects.toMatchObject(REFUSED);
  });

  it('leaves out a role whose relays all have rules off', async () => {
    const guard = makeGuard({
      relays: [
        { role: DeviceRole.Heater, rulesEnabled: false },
        { role: DeviceRole.HeatTape, rulesEnabled: true },
      ],
    });

    await expect(
      guard.assertAcknowledged(SIM_PI, {
        zoneId: PUMPHOUSE.id,
        roles: [DeviceRole.HeatTape],
      }),
    ).resolves.toBeUndefined();
  });

  it('asks nothing of a node that is not admitted, whose readings the zone never reads', async () => {
    await expect(
      makeGuard().assertAcknowledged(
        { ...SIM_PI, status: NodeStatus.Pending } as NodeEntity,
        undefined,
      ),
    ).resolves.toBeUndefined();
  });
});
