import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { DeviceRole, type Node } from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import type { DeviceEntity, PinTransitionEntity } from '../devices/models';
import type { NodesService } from '../nodes/nodes.service';
import type {
  HeldBucketRow,
  HeldBucketsQuery,
  ReadingsService,
} from '../readings/readings.service';
import type { ZoneEntity } from '../zones/models';
import { Co2EnrichmentService } from './co2-enrichment.service';

const NOW = new Date('2026-11-24T19:00:00Z');
const GREENHOUSE_ID = 'greenhouse-zone';
const PROPAGATION_ID = 'propagation-zone';
const PUMPHOUSE_ID = 'pumphouse-zone';
const BURNER_ID = 'burner-device';
const FAN_ID = 'fan-device';

const GREENHOUSE_RULES = {
  enabledRoles: ['co2_generator'],
  sensorPolicy: { default: { source: 'mean' } },
  rules: {
    co2_generator: {
      kind: 'co2-burner',
      dayOffAtC: 28,
      nightOnBelowC: 3,
      co2OnPpm: 1400,
      co2OffPpm: 1500,
      onStale: 'hold',
      sensor: { source: 'node:elantris' },
    },
  },
  daylight: { start: '06:30', end: '18:30' },
  timezone: 'America/Vancouver',
};

const ZONES = [
  {
    id: GREENHOUSE_ID,
    slug: 'greenhouse',
    displayName: 'Greenhouse',
    rulesConfig: GREENHOUSE_RULES as unknown as ZoneEntity['rulesConfig'],
  },
  {
    id: PROPAGATION_ID,
    slug: 'propagation',
    displayName: 'Propagation',
    rulesConfig: null,
  },
  {
    id: PUMPHOUSE_ID,
    slug: 'pumphouse',
    displayName: 'Pumphouse',
    rulesConfig: null,
  },
] as Partial<ZoneEntity>[];

function nodeWithMetrics(
  slug: string,
  zoneId: string,
  metrics: Node['capabilities']['sensors'][number]['metrics'],
): Partial<Node> {
  return {
    slug,
    zoneId,
    online: true,
    lastSeenAt: null,
    latestReadingAt: null,
    capabilities: {
      contractVersion: 1,
      hasRtc: false,
      sensors: [
        { sensorId: 'probe', kind: 'test', metrics, sampleIntervalMs: 10_000 },
      ],
    },
  };
}

const NODES: Partial<Node>[] = [
  nodeWithMetrics('elantris', GREENHOUSE_ID, [
    'temperature',
    'humidity',
    'co2',
  ]),
  nodeWithMetrics('greenhouse', GREENHOUSE_ID, ['temperature']),
  nodeWithMetrics('sprout', PROPAGATION_ID, ['temperature']),
  nodeWithMetrics('patji', PUMPHOUSE_ID, ['temperature', 'co2']),
];

const DEVICES: Partial<DeviceEntity>[] = [
  {
    id: BURNER_ID,
    name: 'CO2 burner',
    role: DeviceRole.Co2Generator,
    zoneId: GREENHOUSE_ID,
  },
  {
    id: FAN_ID,
    name: 'Exhaust fan',
    role: DeviceRole.ExhaustFan,
    zoneId: GREENHOUSE_ID,
  },
  {
    id: 'sprout-burner',
    name: 'Sprout burner',
    role: DeviceRole.Co2Generator,
    zoneId: PROPAGATION_ID,
  },
  {
    id: 'pump-heater',
    name: 'Heater',
    role: DeviceRole.Heater,
    zoneId: PUMPHOUSE_ID,
  },
];

interface FakeTables {
  devices?: Partial<DeviceEntity>[];
  inWindow?: Partial<PinTransitionEntity>[];
  buckets?: HeldBucketRow[];
}

function makeService(tables: FakeTables = {}): {
  service: Co2EnrichmentService;
  bucketQueries: HeldBucketsQuery[];
} {
  const bucketQueries: HeldBucketsQuery[] = [];
  const zones = {
    find: async () => ZONES,
  } as unknown as Repository<ZoneEntity>;
  const devices = {
    find: async () => tables.devices ?? DEVICES,
  } as unknown as Repository<DeviceEntity>;
  const inForceQuery = {
    distinctOn: () => inForceQuery,
    where: () => inForceQuery,
    orderBy: () => inForceQuery,
    addOrderBy: () => inForceQuery,
    getMany: async () => [],
  };
  const transitions = {
    createQueryBuilder: () => inForceQuery,
    find: async () => tables.inWindow ?? [],
  } as unknown as Repository<PinTransitionEntity>;
  const nodes = { findAll: async () => NODES } as unknown as NodesService;
  const readings = {
    bucketHeldReadings: async (query: HeldBucketsQuery) => {
      bucketQueries.push(query);
      return tables.buckets ?? [];
    },
  } as unknown as ReadingsService;
  const config = { get: () => 'America/Edmonton' } as unknown as ConfigService;
  const service = new Co2EnrichmentService(
    zones,
    devices,
    transitions,
    nodes,
    readings,
    new FixedClock(NOW),
    config,
  );
  return { service, bucketQueries };
}

describe('Co2EnrichmentService.buildCo2Enrichment', () => {
  it('reports only zones with a CO2 probe and a CO2 generator, over 30 days unless asked', async () => {
    const { service } = makeService();
    const report = await service.buildCo2Enrichment({});
    expect(report.days).toBe(30);
    expect(report.generatedAt).toBe(NOW.toISOString());
    expect(report.zones.map((zone) => zone.zoneSlug)).toEqual(['greenhouse']);
    expect(report.zones[0].days).toHaveLength(30);
  });

  it("takes the target and source from the zone's burner rule", async () => {
    const { service } = makeService();
    const [greenhouse] = (await service.buildCo2Enrichment({ days: 2 })).zones;
    expect(greenhouse).toMatchObject({
      targetPpm: 1400,
      sensorSource: 'node:elantris',
      hasExhaustFan: true,
      timezone: 'America/Vancouver',
      nodeIds: ['elantris', 'greenhouse'],
    });
  });

  it('says so when the zone has no exhaust fan', async () => {
    const { service } = makeService({
      devices: DEVICES.filter((device) => device.id !== FAN_ID),
    });
    const [greenhouse] = (await service.buildCo2Enrichment({ days: 1 })).zones;
    expect(greenhouse.hasExhaustFan).toBe(false);
    expect(greenhouse.days[0].exhaustWhileGeneratorOn).toBeNull();
  });

  it("buckets the zones' CO2 once, from the start of the oldest day", async () => {
    const { service, bucketQueries } = makeService();
    const report = await service.buildCo2Enrichment({ days: 2 });
    const oldestDay = report.zones[0].days[1];
    expect(bucketQueries).toEqual([
      {
        window: { from: new Date(oldestDay.from), to: NOW },
        bucketMinutes: 5,
        longestHeldMinutes: 1,
        nodeSlugs: ['elantris', 'greenhouse'],
        metric: 'co2',
      },
    ]);
  });

  it("counts the burner's own transitions toward its hours on", async () => {
    const { service } = makeService({
      inWindow: [
        {
          nodeId: 'elantris',
          pin: 5,
          energised: true,
          deviceId: BURNER_ID,
          observedAt: new Date('2026-11-24T17:00:00Z'),
          reason: 'level-changed',
        },
        {
          nodeId: 'elantris',
          pin: 5,
          energised: false,
          deviceId: BURNER_ID,
          observedAt: new Date('2026-11-24T18:00:00Z'),
          reason: 'level-changed',
        },
      ],
    });
    const [today] = (await service.buildCo2Enrichment({ days: 1 })).zones[0]
      .days;
    expect(today.inProgress).toBe(true);
    expect(today.generator.hoursOn).toBe(1);
  });

  it('asks for no readings when no zone is enriched', async () => {
    const { service, bucketQueries } = makeService({ devices: [] });
    expect((await service.buildCo2Enrichment({})).zones).toEqual([]);
    expect(bucketQueries).toEqual([]);
  });
});
