import { QuietSensors } from '../readings/quiet-sensors';
import type { NodeEntity } from '../nodes/models';
import { ConflictException, Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import {
  ApiErrorCode,
  DeviceRole,
  NodeStatus,
  type RulesCycle,
  type RulesEvaluation,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { type Clock, FixedClock } from '../common/clock';
import { VirtualEnvironmentClock } from '../common/virtual-environment-clock';
import type { DevicesService } from '../devices/devices.service';
import type { DeviceEntity } from '../devices/models';
import type { HardwareService } from '../hardware/hardware.service';
import type { SensorReadingEntity } from '../readings/models';
import type { NodesService } from '../nodes/nodes.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import type { ZoneEntity } from '../zones/models';
import { RulesService } from './rules.service';
import { StaleSensorPeriodLog } from './stale-sensor-period-log.service';
import { NoProgressCheck } from './no-progress-check';
import { StuckOnCheck } from './stuck-on-check';
import {
  fakeStaleSensorPeriodTable,
  type FakeStaleSensorPeriodTable,
} from './stale-sensor-period-table.fixtures';

// 20:04Z is 12:04 PST, inside the 06:30-18:30 day window.
const NOW = new Date('2026-01-10T20:04:00Z');
const OBSERVED = new Date('2026-01-10T20:03:30Z');
const QUIET_SINCE = new Date('2026-01-10T19:50:00Z');

function rulesConfig(
  overrides: Partial<ZoneRulesConfig> = {},
): ZoneRulesConfig {
  return {
    enabledRoles: [DeviceRole.Co2Generator],
    sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
    daylight: { start: '06:30', end: '18:30' },
    rules: {
      [DeviceRole.Lights]: {
        kind: 'daylight-thermostat',
        mode: 'heat',
        onAtC: 26,
        offAtC: 27,
        onStale: 'hold',
      },
      [DeviceRole.Co2Generator]: {
        kind: 'co2-burner',
        dayOffAtC: 26,
        nightOnBelowC: 3,
        co2OnPpm: 1400,
        co2OffPpm: 1500,
        onStale: 'hold',
      },
      [DeviceRole.ExhaustFan]: {
        kind: 'thermostat',
        mode: 'cool',
        onAtC: 30,
        offAtC: 29.5,
        onStale: 'hold',
      },
    },
    timezone: 'America/Vancouver',
    ...overrides,
  };
}

function failOnConfig(): ZoneRulesConfig {
  const defaults = rulesConfig();
  const burnerRule = defaults.rules[DeviceRole.Co2Generator];
  if (!burnerRule) throw new Error('the default config has no burner rule');
  return {
    ...defaults,
    rules: {
      ...defaults.rules,
      [DeviceRole.Co2Generator]: { ...burnerRule, onStale: 'on' },
    },
  };
}

function zone(overrides: Partial<ZoneEntity> = {}): ZoneEntity {
  return {
    id: 'zone-1',
    slug: 'greenhouse',
    displayName: 'Greenhouse',
    rulesConfig: rulesConfig(),
    ...overrides,
  } as ZoneEntity;
}

function device(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
  return {
    id: 'dev-burner',
    name: 'CO2 Generator',
    zoneId: 'zone-1',
    gpio: 16,
    onDelayDuration: 300,
    onAt: null,
    offAt: null,
    onLevel: 0,
    rulesEnabled: true,
    role: DeviceRole.Co2Generator,
    ...overrides,
  } as DeviceEntity;
}

interface Setup {
  zones?: ZoneEntity[];
  samples?: {
    slug: string;
    temperature: number;
    co2: number | null;
    observedAt: Date;
    /** Where the node is now and whether it is admitted; the zone under test and admitted when left out. */
    zoneId?: string;
    status?: NodeStatus;
  }[];
  latestReadingsBySensor?: { slug: string; sensorId: string; latest: Date }[];
  quietSensors?: QuietSensors;
  stuckOnCheck?: StuckOnCheck;
  devicesByRole?: Partial<Record<DeviceRole, DeviceEntity[]>>;
  turnOn?: ReturnType<typeof vi.fn>;
  turnOff?: ReturnType<typeof vi.fn>;
  now?: Date;
  clock?: Clock;
  isLeader?: boolean;
  staleSensorPeriodTable?: FakeStaleSensorPeriodTable;
  staleSensorPeriodLog?: StaleSensorPeriodLog;
}

function makeService(setup: Setup = {}) {
  const zoneRows = setup.zones ?? [zone()];
  const samples = setup.samples ?? [
    { slug: 'elantris', temperature: 20, co2: 800, observedAt: OBSERVED },
  ];

  const zones = {
    find: vi.fn(async () => zoneRows),
  } as unknown as Repository<ZoneEntity>;

  const queryBuilder: Record<string, unknown> = {};
  for (const method of [
    'innerJoin',
    'select',
    'addSelect',
    'distinctOn',
    'orderBy',
    'addOrderBy',
  ]) {
    queryBuilder[method] = () => queryBuilder;
  }
  // The zone and admission filters are applied, so a node moved, disabled or unadmitted drops out as it would.
  let sampleFilters: { zoneId?: string; status?: NodeStatus } = {};
  const recordFilter = (_condition: string, parameters?: object) => {
    sampleFilters = { ...sampleFilters, ...parameters };
    return queryBuilder;
  };
  queryBuilder['where'] = recordFilter;
  queryBuilder['andWhere'] = recordFilter;
  const isSampleMatchingFilters = (sample: (typeof samples)[number]) =>
    (sample.zoneId ?? sampleFilters.zoneId) === sampleFilters.zoneId &&
    (sample.status ?? NodeStatus.Admitted) ===
      (sampleFilters.status ?? NodeStatus.Admitted);
  // Only the quiet-sensor query groups, which is how this one builder answers both.
  let isGrouped = false;
  queryBuilder['groupBy'] = () => {
    isGrouped = true;
    return queryBuilder;
  };
  queryBuilder['addGroupBy'] = () => queryBuilder;
  queryBuilder['getRawMany'] = async () =>
    isGrouped
      ? (setup.latestReadingsBySensor ?? [])
      : samples.filter(isSampleMatchingFilters);
  const readings = {
    createQueryBuilder: () => {
      isGrouped = false;
      sampleFilters = {};
      return queryBuilder;
    },
  } as unknown as Repository<SensorReadingEntity>;

  const turnOn = setup.turnOn ?? vi.fn().mockResolvedValue(undefined);
  const turnOff = setup.turnOff ?? vi.fn().mockResolvedValue(undefined);
  const findByRole = vi.fn(async (_zoneId: string, role: DeviceRole) => {
    return setup.devicesByRole?.[role] ?? [];
  });
  const findByRoles = vi.fn(
    async (_zoneId: string, roles: readonly DeviceRole[]) =>
      roles.flatMap((role) => setup.devicesByRole?.[role] ?? []),
  );
  const devices = {
    findByRole,
    findByRoles,
    turnOn,
    turnOff,
  } as unknown as DevicesService;

  const nodes = {
    countNodes: vi.fn().mockResolvedValue({ total: 2, online: 2, pending: 0 }),
  } as unknown as NodesService;
  const publishSystemStatus = vi.fn();
  const publishRulesCycle = vi.fn();
  const forgetRulesCycle = vi.fn();
  const realtime = {
    publishSystemStatus,
    publishRulesCycle,
    forgetRulesCycle,
  } as unknown as RealtimeGateway;
  const hardware = { isLeader: setup.isLeader ?? true } as {
    isLeader: boolean;
  };
  const staleSensorPeriodTable =
    setup.staleSensorPeriodTable ?? fakeStaleSensorPeriodTable();

  const service = new RulesService(
    zones,
    readings,
    devices,
    nodes,
    realtime,
    setup.clock ?? new FixedClock(setup.now ?? NOW),
    // These cases are about what a leader decides; the follower has its own test.
    hardware as HardwareService,
    setup.staleSensorPeriodLog ??
      new StaleSensorPeriodLog(staleSensorPeriodTable.repository),
    setup.quietSensors ??
      new QuietSensors(readings, {
        find: async () =>
          (setup.latestReadingsBySensor ?? []).map((row) => ({
            slug: row.slug,
          })),
      } as unknown as Repository<NodeEntity>),
    setup.stuckOnCheck ?? new StuckOnCheck(),
    new NoProgressCheck(),
  );
  return {
    service,
    staleSensorPeriodTable,
    nodes,
    turnOn,
    turnOff,
    findByRole,
    publishSystemStatus,
    publishRulesCycle,
    forgetRulesCycle,
    hardware,
    zoneRows,
  };
}

describe('zone ownership', () => {
  // A lights row existing is not permission to drive it, which makes re-entering every device safe.
  it('drives only the burner when the zone owns only the burner', async () => {
    const { service, turnOn } = makeService({
      devicesByRole: {
        [DeviceRole.Co2Generator]: [device()],
        [DeviceRole.Lights]: [
          device({
            id: 'dev-lights',
            name: 'Lights',
            gpio: 21,
            role: DeviceRole.Lights,
          }),
        ],
      },
    });

    const [evaluation] = await service.evaluateAll();

    expect(turnOn).toHaveBeenCalledTimes(1);
    expect(turnOn).toHaveBeenCalledWith('dev-burner');

    const byRole = Object.fromEntries(
      evaluation.decisions.map((decision) => [decision.role, decision]),
    );
    expect(byRole[DeviceRole.Co2Generator]).toMatchObject({
      desired: 'on',
      reason: 'co2-below-threshold',
      dispatched: [{ deviceId: 'dev-burner', outcome: 'applied' }],
    });
    expect(byRole[DeviceRole.Lights]).toMatchObject({
      desired: 'noop',
      reason: 'role-not-owned',
      dispatched: [],
    });
  });

  it('does not even look up devices for a role it does not own', async () => {
    const { service, findByRole } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();
    expect(findByRole).toHaveBeenCalledWith('zone-1', DeviceRole.Co2Generator);
    expect(findByRole).not.toHaveBeenCalledWith('zone-1', DeviceRole.Lights);
  });
});

describe('dispatch outcomes', () => {
  it('records a manual override without touching the hardware', async () => {
    const { service, turnOn } = makeService({
      devicesByRole: {
        [DeviceRole.Co2Generator]: [device({ rulesEnabled: false })],
      },
    });
    const [evaluation] = await service.evaluateAll();

    expect(turnOn).not.toHaveBeenCalled();
    expect(evaluation.decisions[1].dispatched).toEqual([
      {
        deviceId: 'dev-burner',
        deviceName: 'CO2 Generator',
        outcome: 'rules-disabled',
      },
    ]);
  });

  // The refusal a rule gets is the same one a human gets from the API.
  it('swallows the anti-short-cycle refusal and reports when it may retry', async () => {
    const turnOn = vi.fn().mockRejectedValue(
      new ConflictException({
        code: ApiErrorCode.DeviceCooldown,
        message: 'within its minimum-off time',
        details: { canTurnOnAt: '2026-01-10T20:09:00.000Z' },
      }),
    );
    const { service } = makeService({
      turnOn,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();

    expect(evaluation.decisions[1].dispatched).toEqual([
      {
        deviceId: 'dev-burner',
        deviceName: 'CO2 Generator',
        outcome: 'cooldown',
        detail: '2026-01-10T20:09:00.000Z',
      },
    ]);
  });

  it('treats already-on as a no-change, not a failure', async () => {
    const turnOn = vi.fn().mockRejectedValue(
      new ConflictException({
        code: ApiErrorCode.DeviceAlreadyOn,
        message: 'already on',
      }),
    );
    const { service } = makeService({
      turnOn,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.decisions[1].dispatched[0].outcome).toBe(
      'already-in-state',
    );
  });

  it('reports a refused node as a failure, with the code', async () => {
    const turnOn = vi.fn().mockRejectedValue(
      new ConflictException({
        code: ApiErrorCode.NodeNotAdmitted,
        message: 'not admitted',
      }),
    );
    const { service } = makeService({
      turnOn,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.decisions[1].dispatched[0]).toMatchObject({
      outcome: 'failed',
      detail: ApiErrorCode.NodeNotAdmitted,
    });
  });

  it('reports a non-HTTP failure without pretending to know a code', async () => {
    const turnOn = vi.fn().mockRejectedValue(new Error('READBACK_MISMATCH'));
    const { service } = makeService({
      turnOn,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.decisions[1].dispatched[0]).toMatchObject({
      outcome: 'failed',
      detail: 'READBACK_MISMATCH',
    });
  });

  // One failure must not stop the rest.
  it('drives every device sharing a role, independently', async () => {
    const turnOff = vi
      .fn()
      .mockRejectedValueOnce(new Error('first one failed'))
      .mockResolvedValueOnce(undefined);
    const { service } = makeService({
      zones: [
        zone({
          rulesConfig: rulesConfig({ enabledRoles: [DeviceRole.ExhaustFan] }),
        }),
      ],
      samples: [
        { slug: 'elantris', temperature: 20, co2: 800, observedAt: OBSERVED },
      ],
      turnOff,
      devicesByRole: {
        [DeviceRole.ExhaustFan]: [
          device({ id: 'fan-1', name: 'Fan 1', role: DeviceRole.ExhaustFan }),
          device({ id: 'fan-2', name: 'Fan 2', role: DeviceRole.ExhaustFan }),
        ],
      },
    });

    const [evaluation] = await service.evaluateAll();
    const fan = evaluation.decisions.find(
      (decision) => decision.role === DeviceRole.ExhaustFan,
    );

    expect(fan).toMatchObject({
      desired: 'off',
      reason: 'temp-below-setpoint',
    });
    expect(fan?.dispatched.map((dispatch) => dispatch.outcome)).toEqual([
      'failed',
      'applied',
    ]);
  });
});

describe('the evaluation record', () => {
  it('echoes back every input that produced the decisions', async () => {
    const { service } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();

    expect(evaluation).toMatchObject({
      zoneId: 'zone-1',
      zoneSlug: 'greenhouse',
      evaluatedAt: NOW.toISOString(),
      minutesSinceMidnightLocal: 12 * 60 + 4,
      localTime: '12:04',
      timezone: 'America/Vancouver',
      enabledRoles: [DeviceRole.Co2Generator],
      staleRoles: [],
    });
    expect(evaluation.climateByRole[DeviceRole.Co2Generator]).toMatchObject({
      temperatureC: 20,
      co2Ppm: 800,
      sourceNodeIds: ['elantris'],
    });
  });

  it('is empty before the first evaluation, then retrievable', async () => {
    const { service } = makeService();
    expect(service.findLastEvaluations()).toEqual([]);
    await service.evaluateAll();
    expect(service.findLastEvaluations()).toHaveLength(1);
  });
});

describe("a virtual environment's clock", () => {
  // 23:30 PST the night before Vancouver springs forward, at an hour a second.
  const WORLD_START = new Date('2026-03-08T07:30:00Z');
  const WORLD_SPEED = 3600;
  const SECONDS_TO_SEVEN_PDT = 6.5;

  it('carries the rules and the daylight window across a DST change on its time', async () => {
    let monotonicMilliseconds = 0;
    const clock = await VirtualEnvironmentClock.start(
      async () => ({ worldTime: WORLD_START, speed: WORLD_SPEED }),
      () => monotonicMilliseconds,
    );
    const sample = {
      slug: 'elantris',
      temperature: 20,
      co2: null,
      observedAt: WORLD_START,
    };
    const { service } = makeService({
      clock,
      zones: [
        zone({
          rulesConfig: rulesConfig({ enabledRoles: [DeviceRole.Lights] }),
        }),
      ],
      samples: [sample],
      devicesByRole: {
        [DeviceRole.Lights]: [
          device({ id: 'dev-lights', role: DeviceRole.Lights, gpio: 21 }),
        ],
      },
    });

    const [lateEvening] = await service.evaluateAll();
    monotonicMilliseconds += SECONDS_TO_SEVEN_PDT * 1_000;
    sample.observedAt = clock.now();
    const [morning] = await service.evaluateAll();

    expect(lateEvening).toMatchObject({
      evaluatedAt: '2026-03-08T07:30:00.000Z',
      localTime: '23:30',
    });
    expect(lateEvening.decisions[0]).toMatchObject({
      role: DeviceRole.Lights,
      reason: 'outside-window',
    });
    // 14:00Z is 07:00 PDT, inside the 06:30 window; read as PST it would still be 06:00 and dark.
    expect(morning).toMatchObject({
      evaluatedAt: '2026-03-08T14:00:00.000Z',
      localTime: '07:00',
      staleRoles: [],
    });
    expect(morning.decisions[0]).toMatchObject({
      role: DeviceRole.Lights,
      desired: 'on',
      reason: 'temp-below-setpoint',
    });
  });
});

describe('degraded conditions', () => {
  // Failing off can freeze the greenhouse, and forcing heat on can cook it.
  it('holds last state and dispatches nothing when the sensors are stale', async () => {
    const { service, turnOn, turnOff } = makeService({
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();

    expect(evaluation.staleRoles).toEqual([
      DeviceRole.Lights,
      DeviceRole.Co2Generator,
      DeviceRole.ExhaustFan,
    ]);
    expect(evaluation.decisions[1]).toMatchObject({
      desired: 'noop',
      reason: 'sensor-stale',
    });
    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).not.toHaveBeenCalled();
  });

  it('holds on its onStale, under no-sensor, when no node has reported at all', async () => {
    const { service, turnOn } = makeService({
      samples: [],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.decisions[1]).toMatchObject({
      desired: 'noop',
      reason: 'no-sensor',
    });
    expect(turnOn).not.toHaveBeenCalled();
  });

  it('keeps evaluating other zones when one zone is misconfigured', async () => {
    const broken = zone({
      id: 'zone-broken',
      slug: 'broken',
      rulesConfig: rulesConfig({ timezone: 'Mars/Olympus_Mons' }),
    });
    const { service } = makeService({
      zones: [broken, zone()],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });

    const evaluations = await service.evaluateAll();
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0].zoneSlug).toBe('greenhouse');
  });

  // A typo used to read as undefined and sit calmly in its dead band; now the whole zone is refused.
  it('refuses a zone whose rules_config does not parse, and drives nothing', async () => {
    const typo = rulesConfig();
    (typo.rules[DeviceRole.Co2Generator] as unknown as Record<string, unknown>)[
      'co2OnPmm'
    ] = 1400;
    const { service, turnOn, turnOff } = makeService({
      zones: [zone({ rulesConfig: typo })],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });

    expect(await service.evaluateAll()).toEqual([]);
    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).not.toHaveBeenCalled();
    expect(service.findFailingZones().get('greenhouse')).toMatch(
      /co2OnPmm is not a recognised setting/,
    );
  });

  it('forgets a failure once the zone evaluates again', async () => {
    const broken = zone({ rulesConfig: rulesConfig({ timezone: 'X/Y' }) });
    const { service } = makeService({
      zones: [broken],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();
    expect(service.findFailingZones().has('greenhouse')).toBe(true);

    broken.rulesConfig = rulesConfig();
    await service.evaluateAll();
    expect(service.findFailingZones().size).toBe(0);
  });

  // A broken zone there used to stop the server starting.
  it('starts despite a zone with a broken config', async () => {
    const { service } = makeService({
      zones: [zone({ rulesConfig: {} as ZoneRulesConfig })],
    });
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('skips a tick while the previous evaluation is still running', async () => {
    const { service } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const evaluateAll = vi.spyOn(service, 'evaluateAll');

    await Promise.all([service.tick(), service.tick()]);
    expect(evaluateAll).toHaveBeenCalledTimes(1);
  });

  it('logs ownership on bootstrap without evaluating anything', async () => {
    const { service, turnOn } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.onApplicationBootstrap();
    expect(turnOn).not.toHaveBeenCalled();
  });
});

describe('a zone left with no sensor for a role it owns', () => {
  const PUMPHOUSE_ID = 'zone-pumphouse';
  const PUMPHOUSE = zone({
    id: PUMPHOUSE_ID,
    slug: 'pumphouse',
    displayName: 'Pumphouse',
    rulesConfig: {
      enabledRoles: [DeviceRole.Heater],
      sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
      rules: {
        [DeviceRole.Heater]: {
          kind: 'thermostat',
          mode: 'heat',
          onAtC: 2,
          offAtC: 5,
          onStale: 'on',
        },
      },
      timezone: 'America/Vancouver',
    },
  });
  const HEATER = device({
    id: 'dev-heater',
    name: 'Pumphouse heater',
    zoneId: PUMPHOUSE_ID,
    role: DeviceRole.Heater,
  });
  const PATJI_READING = {
    slug: 'patji',
    temperature: 8,
    co2: null,
    observedAt: OBSERVED,
  };
  const LAST_NODE_LOST = [
    {
      way: 'disabled',
      sample: { ...PATJI_READING, status: NodeStatus.Disabled },
    },
    {
      way: 'unadmitted',
      sample: { ...PATJI_READING, status: NodeStatus.Pending },
    },
    {
      way: 'moved to another zone',
      sample: { ...PATJI_READING, zoneId: 'zone-1' },
    },
  ];

  function pumphouseWithLastNode(sample: Setup['samples']) {
    return makeService({
      zones: [PUMPHOUSE],
      samples: sample,
      devicesByRole: { [DeviceRole.Heater]: [HEATER] },
    });
  }

  it('reads the warm probe while patji is admitted in the zone, and leaves the heater off', async () => {
    const { service, turnOn, turnOff } = pumphouseWithLastNode([PATJI_READING]);
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.rolesWithNoSensor).toEqual([]);
    expect(evaluation.decisions[0]).toMatchObject({
      desired: 'off',
      reason: 'temp-above-setpoint',
    });
    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).toHaveBeenCalledWith(HEATER.id);
  });

  it.each(LAST_NODE_LOST)(
    'turns the heater ON by its onStale when its last node is $way',
    async ({ sample }) => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service, turnOn } = pumphouseWithLastNode([sample]);
      const [evaluation] = await service.evaluateAll();
      expect(evaluation.rolesWithNoSensor).toEqual([DeviceRole.Heater]);
      expect(evaluation.staleRoles).toEqual([]);
      expect(evaluation.decisions[0]).toMatchObject({
        role: DeviceRole.Heater,
        desired: 'on',
        reason: 'no-sensor-failsafe',
        dispatched: [expect.objectContaining({ outcome: 'applied' })],
      });
      expect(turnOn).toHaveBeenCalledWith(HEATER.id);
      vi.restoreAllMocks();
    },
  );

  it.each(LAST_NODE_LOST)(
    'logs at ERROR, naming the zone and the role, when its last node is $way',
    async ({ sample }) => {
      const errors = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const { service } = pumphouseWithLastNode([sample]);
      await service.evaluateAll();
      expect(errors).toHaveBeenCalledWith(
        'Zone "pumphouse" has NO SENSOR for "heater" - applying its onStale "on"',
      );
      vi.restoreAllMocks();
    },
  );

  it.each(LAST_NODE_LOST)(
    'raises sensorStale and says what the heater is doing when its last node is $way',
    async ({ sample }) => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service, publishSystemStatus } = pumphouseWithLastNode([sample]);
      await service.evaluateAll();
      expect(publishSystemStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          sensorStale: true,
          staleRoles: [],
          rolesWithNoSensor: [DeviceRole.Heater],
          staleControls: [
            {
              zoneSlug: 'pumphouse',
              zoneName: 'Pumphouse',
              role: DeviceRole.Heater,
              cause: 'no-sensor',
              desired: 'on',
              devices: [
                {
                  deviceId: HEATER.id,
                  deviceName: HEATER.name,
                  outcome: 'applied',
                },
              ],
            },
          ],
        }),
      );
      vi.restoreAllMocks();
    },
  );

  it.each(LAST_NODE_LOST)(
    'opens a stale-sensor period with the policy it applied when its last node is $way',
    async ({ sample }) => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service, staleSensorPeriodTable } = pumphouseWithLastNode([
        sample,
      ]);
      await service.evaluateAll();
      await service.evaluateAll();
      expect(staleSensorPeriodTable.rows).toEqual([
        expect.objectContaining({
          zoneId: PUMPHOUSE_ID,
          role: DeviceRole.Heater,
          policy: 'on',
          endedAt: null,
        }),
      ]);
      vi.restoreAllMocks();
    },
  );

  it('stays quiet for a role the zone does not own, with no sensor or not', async () => {
    const errors = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const unowned = zone({
      ...PUMPHOUSE,
      rulesConfig: { ...PUMPHOUSE.rulesConfig, enabledRoles: [] },
    });
    const {
      service,
      turnOn,
      findByRole,
      publishSystemStatus,
      staleSensorPeriodTable,
    } = makeService({
      zones: [unowned],
      samples: [],
      devicesByRole: { [DeviceRole.Heater]: [HEATER] },
    });
    const [evaluation] = await service.evaluateAll();
    expect(evaluation.rolesWithNoSensor).toEqual([]);
    expect(evaluation.decisions[0]).toMatchObject({
      desired: 'noop',
      reason: 'role-not-owned',
    });
    expect(turnOn).not.toHaveBeenCalled();
    expect(findByRole).not.toHaveBeenCalledWith(
      PUMPHOUSE_ID,
      DeviceRole.Heater,
    );
    expect(errors).not.toHaveBeenCalled();
    expect(staleSensorPeriodTable.rows).toEqual([]);
    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        sensorStale: false,
        rolesWithNoSensor: [],
        staleControls: [],
      }),
    );
    vi.restoreAllMocks();
  });
});

// docs/Safety.md layer 3: a burner running against its command is alarmed, never cut.
describe('a burner stuck on after its off command', () => {
  const TICK_SECONDS = 10;
  const TICKS_PAST_DRAIN = 8;
  const STUCK_CO2_STEP_PPM = 7.5;

  async function runStuckBurner(): Promise<ReturnType<typeof makeService>> {
    const clock = new FixedClock(NOW);
    const samples = [
      { slug: 'elantris', temperature: 20, co2: 1500, observedAt: NOW },
    ];
    const turnedOffAt = new Date(NOW.getTime() - 120_000);
    const harness = makeService({
      clock,
      samples,
      devicesByRole: {
        [DeviceRole.Co2Generator]: [
          device({
            onAt: new Date(turnedOffAt.getTime() - 1),
            offAt: turnedOffAt,
          }),
        ],
      },
      turnOff: vi
        .fn()
        .mockRejectedValue(
          new ConflictException({ code: ApiErrorCode.DeviceAlreadyOff }),
        ),
    });
    for (let tick = 0; tick <= TICKS_PAST_DRAIN; tick += 1) {
      samples[0] = {
        ...samples[0],
        co2: 1500 + tick * STUCK_CO2_STEP_PPM,
        observedAt: clock.now(),
      };
      await harness.service.evaluateAll();
      clock.advanceSeconds(TICK_SECONDS);
    }
    return harness;
  }

  it('names the co2_generator in the system status', async () => {
    const { publishSystemStatus } = await runStuckBurner();

    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        stuckOnControls: [
          expect.objectContaining({
            zoneSlug: 'greenhouse',
            role: DeviceRole.Co2Generator,
            metric: 'co2',
          }),
        ],
      }),
    );
  });

  it('does not call the zone unevaluated when the check itself fails', async () => {
    const { service, findByRole } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    findByRole
      .mockImplementationOnce(async () => [device()])
      .mockRejectedValueOnce(new Error('connection reset'));

    const evaluations = await service.evaluateAll();

    expect(evaluations).toHaveLength(1);
    expect(service.findFailingZones().size).toBe(0);
  });

  it('stops reporting it once the server is no longer the leader', async () => {
    const { service, hardware } = await runStuckBurner();
    expect(service.findStuckOnControls()).toHaveLength(1);

    hardware.isLeader = false;
    await service.tick();

    expect(service.findStuckOnControls()).toEqual([]);
  });

  it('commands nothing beyond what the rules decided', async () => {
    const { service, turnOn, turnOff } = await runStuckBurner();

    expect(turnOn).not.toHaveBeenCalled();
    expect(turnOff).toHaveBeenCalledTimes(TICKS_PAST_DRAIN + 1);
    expect(service.findStuckOnControls()).toHaveLength(1);
  });
});

// docs/Safety.md layer 3: a burner that runs without heating is alarmed, never cut or switched.
describe('a burner that runs without its zone rising', () => {
  const TICK_SECONDS = 10;
  // The 5 min CO2 window after the 10 min settle, plus its baseline.
  const TICKS_ACROSS_WINDOW = 31;
  const SETTLED_RUN_MILLISECONDS = 600_000;
  const FALLING_CO2_STEP_PPM = 1;

  async function runUnlitBurner(
    options: { stuckOnCheck?: StuckOnCheck; exhaustFans?: DeviceEntity[] } = {},
  ): Promise<ReturnType<typeof makeService>> {
    const clock = new FixedClock(NOW);
    const samples = [
      { slug: 'elantris', temperature: 20, co2: 1300, observedAt: NOW },
    ];
    const harness = makeService({
      clock,
      samples,
      stuckOnCheck: options.stuckOnCheck,
      devicesByRole: {
        [DeviceRole.Co2Generator]: [
          device({ onAt: new Date(NOW.getTime() - SETTLED_RUN_MILLISECONDS) }),
        ],
        [DeviceRole.ExhaustFan]: options.exhaustFans ?? [],
      },
      turnOn: vi
        .fn()
        .mockRejectedValue(
          new ConflictException({ code: ApiErrorCode.DeviceAlreadyOn }),
        ),
    });
    for (let tick = 0; tick < TICKS_ACROSS_WINDOW; tick += 1) {
      samples[0] = {
        ...samples[0],
        co2: 1300 - tick * FALLING_CO2_STEP_PPM,
        observedAt: clock.now(),
      };
      await harness.service.evaluateAll();
      clock.advanceSeconds(TICK_SECONDS);
    }
    return harness;
  }

  it('names the co2_generator in the system status', async () => {
    const { publishSystemStatus } = await runUnlitBurner();

    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        noProgressControls: [
          expect.objectContaining({
            zoneSlug: 'greenhouse',
            role: DeviceRole.Co2Generator,
            metric: 'co2',
          }),
        ],
      }),
    );
  });

  it('stops reporting it once the server is no longer the leader', async () => {
    const { service, hardware, publishSystemStatus } = await runUnlitBurner();
    expect(service.findNoProgressControls()).toHaveLength(1);

    hardware.isLeader = false;
    await service.tick();

    expect(service.findNoProgressControls()).toEqual([]);
    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ noProgressControls: [] }),
    );
  });

  it('is still reported when the stuck-on check fails', async () => {
    const failingStuckOnCheck = new StuckOnCheck();
    vi.spyOn(failingStuckOnCheck, 'observe').mockImplementation(() => {
      throw new Error('stuck-on check broke');
    });
    const { service } = await runUnlitBurner({
      stuckOnCheck: failingStuckOnCheck,
    });

    expect(service.findNoProgressControls()).toHaveLength(1);
  });

  it('is not reported by day while the zone exhaust fan runs', async () => {
    const runningFan = device({
      role: DeviceRole.ExhaustFan,
      onAt: new Date(NOW.getTime() - SETTLED_RUN_MILLISECONDS),
    });
    const { service } = await runUnlitBurner({ exhaustFans: [runningFan] });

    expect(service.findNoProgressControls()).toEqual([]);
  });

  it('commands nothing beyond what the rules decided', async () => {
    const { service, turnOn, turnOff } = await runUnlitBurner();

    expect(turnOff).not.toHaveBeenCalled();
    expect(turnOn).toHaveBeenCalledTimes(TICKS_ACROSS_WINDOW);
    expect(service.findNoProgressControls()).toHaveLength(1);
  });
});

// Holding last state is only sound if the alarm is visible, and this event drives the banner.
describe('system status fan-out', () => {
  it('publishes a healthy status once per cycle, not once per zone', async () => {
    const { service, publishSystemStatus } = makeService({
      zones: [zone(), zone({ id: 'zone-2', slug: 'shed' })],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledTimes(1);
    expect(publishSystemStatus).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      sensorStale: false,
      staleRoles: [],
      rolesWithNoSensor: [],
      quietSensors: [],
      staleControls: [],
      stuckOnControls: [],
      noProgressControls: [],
      nodesOnline: 2,
      nodesTotal: 2,
      nodesPending: 0,
      isLeading: true,
      lastEvaluationAt: NOW.toISOString(),
    });
  });

  it('names each quiet sensor with its last reading, even while the rules have others', async () => {
    const { service, publishSystemStatus } = makeService({
      latestReadingsBySensor: [
        { slug: 'patji', sensorId: 'pipes', latest: QUIET_SINCE },
        { slug: 'patji', sensorId: 'air-1', latest: OBSERVED },
      ],
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        sensorStale: false,
        quietSensors: [
          {
            nodeId: 'patji',
            sensorId: 'pipes',
            lastReadingAt: QUIET_SINCE.toISOString(),
          },
        ],
      }),
    );
  });

  // The role alone cannot say which zone's heater, nor what the policy did to it.
  it('says what each zone is doing on its stale policy, device by device', async () => {
    const { service, publishSystemStatus } = makeService({
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        staleControls: [
          {
            zoneSlug: 'greenhouse',
            zoneName: 'Greenhouse',
            role: DeviceRole.Co2Generator,
            cause: 'sensors-quiet',
            desired: 'noop',
            devices: [
              {
                deviceId: device().id,
                deviceName: device().name,
                outcome: null,
              },
            ],
          },
        ],
      }),
    );
  });

  it('raises sensorStale so the dashboard can raise its banner', async () => {
    const { service, publishSystemStatus } = makeService({
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        sensorStale: true,
        staleRoles: [
          DeviceRole.Lights,
          DeviceRole.Co2Generator,
          DeviceRole.ExhaustFan,
        ],
      }),
    );
  });

  // All of a node's probes going quiet often means the node is unreachable, so its relay too.
  it('says when a stale policy could not reach its device', async () => {
    const { service, publishSystemStatus } = makeService({
      zones: [zone({ rulesConfig: failOnConfig() })],
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
      turnOn: vi.fn().mockRejectedValue(new Error('node offline')),
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        staleControls: [
          expect.objectContaining({
            desired: 'on',
            devices: [
              {
                deviceId: device().id,
                deviceName: device().name,
                outcome: 'failed',
              },
            ],
          }),
        ],
      }),
    );
  });

  // The alarm is sensorStale; the quiet-sensor list only describes it.
  it('still raises sensorStale when the quiet sensors cannot be listed', async () => {
    const { service, publishSystemStatus } = makeService({
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
      quietSensors: {
        find: vi.fn().mockRejectedValue(new Error('db gone')),
      } as unknown as QuietSensors,
    });
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({ sensorStale: true, quietSensors: [] }),
    );
  });

  it('still raises sensorStale when a held role cannot look up its devices', async () => {
    const { service, publishSystemStatus, findByRole } = makeService({
      samples: [
        {
          slug: 'elantris',
          temperature: 20,
          co2: 800,
          observedAt: new Date('2026-01-10T19:00:00Z'),
        },
      ],
    });
    findByRole.mockRejectedValue(new Error('db gone'));
    await service.evaluateAll();

    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({ sensorStale: true, staleControls: [] }),
    );
  });

  // Losing the status here would remove the banner exactly when something is wrong.
  it('still publishes a status when a zone fails to evaluate', async () => {
    const { service, publishSystemStatus } = makeService({
      zones: [
        zone({
          id: 'z-bad',
          slug: 'broken',
          rulesConfig: rulesConfig({ timezone: 'X/Y' }),
        }),
      ],
    });
    await service.evaluateAll();
    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({ lastEvaluationAt: null }),
    );
  });
});

describe('a follower evaluates nothing', () => {
  it('does not dispatch, even where a leader plainly would', async () => {
    // Identical inputs except the role, which makes this evidence rather than a tautology.
    const leader = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await leader.service.tick();
    expect(leader.turnOn).toHaveBeenCalledWith('dev-burner');

    const follower = makeService({
      isLeader: false,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await follower.service.tick();
    expect(follower.turnOn).not.toHaveBeenCalled();
    expect(follower.turnOff).not.toHaveBeenCalled();
  });
});

function cycleOf(evaluations: RulesEvaluation[]): RulesCycle {
  return { at: NOW.toISOString(), evaluations, failingZones: [] };
}

describe('publishing each rules cycle', () => {
  it('publishes every evaluation of the cycle in one message', async () => {
    const { service, publishRulesCycle } = makeService({
      zones: [zone(), zone({ id: 'zone-2', slug: 'shed' })],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    const evaluations = await service.evaluateAll();

    expect(publishRulesCycle).toHaveBeenCalledTimes(1);
    expect(publishRulesCycle).toHaveBeenCalledWith(cycleOf(evaluations));
  });

  it('names a zone that could not be evaluated, with the reason', async () => {
    const { service, publishRulesCycle } = makeService({
      zones: [
        zone({ rulesConfig: rulesConfig({ timezone: 'Mars/Olympus_Mons' }) }),
      ],
    });
    await service.evaluateAll();

    const cycle = publishRulesCycle.mock.calls[0][0];
    expect(cycle.evaluations).toEqual([]);
    expect(cycle.failingZones).toEqual([
      { zoneSlug: 'greenhouse', reason: expect.stringMatching(/Mars/) },
    ]);
  });

  it('serves the newest cycle for first paint', async () => {
    const { service } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    expect(service.findLatestRulesCycle()).toBeNull();
    const evaluations = await service.evaluateAll();
    expect(service.findLatestRulesCycle()).toEqual(cycleOf(evaluations));
  });

  it('forgets the failure of a zone that has since been deleted', async () => {
    const broken = zone({
      id: 'zone-broken',
      slug: 'broken',
      rulesConfig: rulesConfig({ timezone: 'Mars/Olympus_Mons' }),
    });
    const { service, zoneRows } = makeService({ zones: [broken, zone()] });
    await service.evaluateAll();
    expect(
      service
        .findLatestRulesCycle()
        ?.failingZones.map((failure) => failure.zoneSlug),
    ).toEqual(['broken']);

    zoneRows.splice(0, 1);
    await service.evaluateAll();
    expect(service.findLatestRulesCycle()?.failingZones).toEqual([]);
    expect(service.findFailingZones().has('broken')).toBe(false);
  });

  it('forgets its last cycle once it is no longer the leader', async () => {
    const { service, hardware, forgetRulesCycle } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.tick();
    expect(service.findLatestRulesCycle()).not.toBeNull();

    hardware.isLeader = false;
    await service.tick();
    expect(service.findLatestRulesCycle()).toBeNull();
    expect(forgetRulesCycle).toHaveBeenCalledTimes(1);

    await service.tick();
    expect(forgetRulesCycle).toHaveBeenCalledTimes(1);
  });

  // A follower's own dashboard has to say it is not in charge; silence would read as a healthy leader.
  it('still publishes a status, saying it is not leading', async () => {
    const { service, publishSystemStatus } = makeService({ isLeader: false });
    await service.tick();
    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        isLeading: false,
        sensorStale: false,
        lastEvaluationAt: null,
      }),
    );
  });

  it('survives a database error on the timer, as follower or leader', async () => {
    for (const isLeader of [false, true]) {
      const { service, nodes } = makeService({ isLeader });
      vi.mocked(nodes.countNodes).mockRejectedValueOnce(new Error('db gone'));
      await expect(service.tick()).resolves.toBeUndefined();
    }
  });

  it('says it is following as soon as it boots, without waiting for a tick', async () => {
    const { service, publishSystemStatus } = makeService({ isLeader: false });
    await service.onApplicationBootstrap();
    expect(publishSystemStatus).toHaveBeenCalledTimes(1);
    expect(publishSystemStatus).toHaveBeenCalledWith(
      expect.objectContaining({ isLeading: false, lastEvaluationAt: null }),
    );
  });

  it('boots as a follower, with a warning, even when the node counts cannot be read', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const { service, nodes, publishSystemStatus } = makeService({
      isLeader: false,
    });
    vi.mocked(nodes.countNodes).mockRejectedValueOnce(new Error('db gone'));
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(publishSystemStatus).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not announce following at boot'),
    );
    warn.mockRestore();
  });

  // Before its first evaluation a leader cannot know whether a sensor is stale, so it must not claim none is.
  it('leaves a leader to announce itself with its first evaluation', async () => {
    const { service, publishSystemStatus } = makeService();
    await service.onApplicationBootstrap();
    expect(publishSystemStatus).not.toHaveBeenCalled();
  });

  it('reports following on the first tick that runs as a follower', async () => {
    const { service, hardware, publishSystemStatus } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.tick();
    hardware.isLeader = false;
    await service.tick();
    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ isLeading: false }),
    );
  });

  it('reports leading on the first tick that runs as the leader', async () => {
    const { service, hardware, publishSystemStatus } = makeService({
      isLeader: false,
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.tick();
    hardware.isLeader = true;
    await service.tick();
    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ isLeading: true }),
    );
  });

  it('publishes no cycle when a follower is asked to evaluate', async () => {
    const { service, publishRulesCycle } = makeService({ isLeader: false });
    await service.evaluateAll();
    expect(publishRulesCycle).not.toHaveBeenCalled();
    expect(service.findLatestRulesCycle()).toBeNull();
  });

  // A follower's tick always says nothing is stale; an evaluation by hand must not say otherwise and flash the banner.
  it('publishes the same not-leading status when a follower is asked to evaluate', async () => {
    const { service, publishSystemStatus } = makeService({ isLeader: false });
    await service.evaluateAll();
    expect(publishSystemStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isLeading: false,
        sensorStale: false,
        staleRoles: [],
        lastEvaluationAt: null,
      }),
    );
  });
});

describe('recording stale-sensor periods', () => {
  const STALE_SAMPLE = {
    slug: 'elantris',
    temperature: 2,
    co2: 800,
    observedAt: new Date('2026-01-10T19:00:00Z'),
  };
  const FRESH_SAMPLE = { ...STALE_SAMPLE, observedAt: OBSERVED };
  const BURNER_ON_WHEN_STALE = zone({
    rulesConfig: rulesConfig({
      rules: {
        ...rulesConfig().rules,
        [DeviceRole.Co2Generator]: {
          ...rulesConfig().rules[DeviceRole.Co2Generator]!,
          onStale: 'on',
        },
      },
    }),
  });
  const SCENARIOS: { name: string; setup: Setup }[] = [
    { name: 'stale on hold', setup: { samples: [STALE_SAMPLE] } },
    {
      name: 'stale on a failsafe',
      setup: { samples: [STALE_SAMPLE], zones: [BURNER_ON_WHEN_STALE] },
    },
    { name: 'fresh', setup: { samples: [FRESH_SAMPLE] } },
  ];

  function recordingOff(): StaleSensorPeriodLog {
    return {
      recordEvaluation: async () => undefined,
      closeOpenPeriods: async () => undefined,
    } as unknown as StaleSensorPeriodLog;
  }

  function failingTable(): FakeStaleSensorPeriodTable {
    const table = fakeStaleSensorPeriodTable();
    table.failWrites();
    return table;
  }

  async function runTwoEvaluations(setup: Setup) {
    const { service, turnOn, turnOff } = makeService({
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
      ...setup,
    });
    const evaluations = [
      await service.evaluateAll(),
      await service.evaluateAll(),
    ];
    return {
      evaluations,
      turnOn: turnOn.mock.calls,
      turnOff: turnOff.mock.calls,
    };
  }

  // History only: the rules must decide and drive exactly as they would with nothing recorded.
  it.each(SCENARIOS)(
    'decides and dispatches the same with recording on, off or failing: $name',
    async ({ setup }) => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const withRecordingOff = await runTwoEvaluations({
        ...setup,
        staleSensorPeriodLog: recordingOff(),
      });
      const withRecordingOn = await runTwoEvaluations(setup);
      const withRecordingFailing = await runTwoEvaluations({
        ...setup,
        staleSensorPeriodTable: failingTable(),
      });
      expect(withRecordingOn).toEqual(withRecordingOff);
      expect(withRecordingFailing).toEqual(withRecordingOff);
      vi.restoreAllMocks();
    },
  );

  it('records the policy a leader applied, once per stale stretch', async () => {
    const { service, staleSensorPeriodTable } = makeService({
      samples: [STALE_SAMPLE],
      zones: [BURNER_ON_WHEN_STALE],
      devicesByRole: { [DeviceRole.Co2Generator]: [device()] },
    });
    await service.evaluateAll();
    await service.evaluateAll();
    expect(staleSensorPeriodTable.rows).toEqual([
      expect.objectContaining({
        zoneId: 'zone-1',
        role: DeviceRole.Co2Generator,
        policy: 'on',
        startedAt: NOW,
        endedAt: null,
      }),
    ]);
  });

  it('records nothing for the roles the zone does not own', async () => {
    const { service, staleSensorPeriodTable } = makeService({
      samples: [STALE_SAMPLE],
    });
    await service.evaluateAll();
    expect(staleSensorPeriodTable.rows.map((row) => row.role)).toEqual([
      DeviceRole.Co2Generator,
    ]);
  });

  it('records nothing when a follower is asked to evaluate', async () => {
    const { service, staleSensorPeriodTable } = makeService({
      samples: [STALE_SAMPLE],
      isLeader: false,
    });
    await service.evaluateAll();
    expect(staleSensorPeriodTable.rows).toEqual([]);
  });

  it('closes the periods a box left open when it boots as a follower', async () => {
    const staleSensorPeriodTable = fakeStaleSensorPeriodTable([
      {
        id: 'left-open',
        zoneId: 'zone-1',
        role: DeviceRole.Co2Generator,
        policy: 'hold',
        startedAt: OBSERVED,
        endedAt: null,
      },
    ]);
    const { service } = makeService({
      isLeader: false,
      staleSensorPeriodTable,
    });
    await service.onApplicationBootstrap();
    expect(staleSensorPeriodTable.rows[0].endedAt).toEqual(NOW);
  });

  it('leaves a leader to carry on or close them at its first evaluation', async () => {
    const staleSensorPeriodTable = fakeStaleSensorPeriodTable([
      {
        id: 'left-open',
        zoneId: 'zone-1',
        role: DeviceRole.Co2Generator,
        policy: 'hold',
        startedAt: OBSERVED,
        endedAt: null,
      },
    ]);
    const { service } = makeService({ staleSensorPeriodTable });
    await service.onApplicationBootstrap();
    expect(staleSensorPeriodTable.rows[0].endedAt).toBeNull();
  });
});
