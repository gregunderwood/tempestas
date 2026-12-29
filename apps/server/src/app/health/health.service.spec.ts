import { QuietSensors } from '../readings/quiet-sensors';
import type { NodeEntity } from '../nodes/models';
import type { DataSource, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import {
  DeviceRole,
  type NoProgressControl,
  formatHubContract,
  HUB_CONTRACT,
  type ReleaseStatus,
  type RulesEvaluation,
  type StuckOnControl,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { EnvironmentSetting } from '../common/environment-setting';
import type { NodesService } from '../nodes/nodes.service';
import type { SensorReadingEntity } from '../readings/models';
import type { RulesService } from '../rules/rules.service';
import { HealthService } from './health.service';
import { DivergenceLog } from '../common/divergence-log';
import type { TimezoneDisagreement } from './timezone-agreement';
import type { TimezoneCheckService } from './timezone-check.service';
import type { SystemStatusService } from '../system/system-status.service';

const NOW = new Date('2026-01-10T12:00:00Z');

function evaluation(overrides: Partial<RulesEvaluation> = {}): RulesEvaluation {
  return {
    zoneId: 'zone-1',
    zoneSlug: 'greenhouse',
    evaluatedAt: NOW.toISOString(),
    minutesSinceMidnightLocal: 240,
    localTime: '04:00',
    timezone: 'America/Vancouver',
    enabledRoles: [DeviceRole.Co2Generator],
    climateByRole: {},
    staleRoles: [],
    rolesWithNoSensor: [],
    decisions: [],
    ...overrides,
  };
}

interface Setup {
  isDatabaseUp?: boolean;
  latestReading?: Date | null;
  counts?: { total: number; online: number; pending: number };
  evaluations?: RulesEvaluation[];
  failingZones?: Map<string, string>;
  stuckOnControls?: StuckOnControl[];
  noProgressControls?: NoProgressControl[];
  latestReadingPerSensor?: { slug: string; sensorId: string; latest: Date }[];
  refusals?: { slug: string; sensorId: string; reason: string }[];
  divergences?: DivergenceLog;
  timezoneDisagreements?: TimezoneDisagreement[];
  environment?: string;
  release?: ReleaseStatus | null;
}

function makeService(setup: Setup = {}) {
  const dataSource = {
    query: vi.fn(async () => {
      if (setup.isDatabaseUp === false) throw new Error('ECONNREFUSED');
      return [{ '1': 1 }];
    }),
  } as unknown as DataSource;

  const queryBuilder = {
    select: () => queryBuilder,
    addSelect: () => queryBuilder,
    innerJoin: () => queryBuilder,
    where: () => queryBuilder,
    andWhere: () => queryBuilder,
    groupBy: () => queryBuilder,
    addGroupBy: () => queryBuilder,
    getRawOne: async () => ({
      latest: setup.latestReading === undefined ? NOW : setup.latestReading,
    }),
    getRawMany: async () => setup.latestReadingPerSensor ?? [],
  };
  const readings = {
    createQueryBuilder: () => queryBuilder,
  } as unknown as Repository<SensorReadingEntity>;

  const nodes = {
    countNodes: vi
      .fn()
      .mockResolvedValue(setup.counts ?? { total: 2, online: 2, pending: 0 }),
  } as unknown as NodesService;
  const rules = {
    findLastEvaluations: vi.fn(() => setup.evaluations ?? [evaluation()]),
    findFailingZones: vi.fn(() => setup.failingZones ?? new Map()),
    findStuckOnControls: vi.fn(() => setup.stuckOnControls ?? []),
    findNoProgressControls: vi.fn(() => setup.noProgressControls ?? []),
  } as unknown as RulesService;

  const quietSensors = new QuietSensors(
    readings,
    admittedNodes([
      ...(setup.latestReadingPerSensor ?? []),
      ...(setup.refusals ?? []),
    ]),
  );
  for (const refusal of setup.refusals ?? []) {
    quietSensors.noteRefusal(
      refusal.slug,
      refusal.sensorId,
      refusal.reason,
      NOW,
    );
  }

  return new HealthService(
    dataSource,
    readings,
    nodes,
    rules,
    new FixedClock(NOW),
    setup.divergences ?? new DivergenceLog(),
    {
      findDisagreements: () => setup.timezoneDisagreements ?? [],
    } as unknown as TimezoneCheckService,
    new EnvironmentSetting(
      new ConfigService({ TEMPESTAS_ENVIRONMENT: setup.environment }),
    ),
    quietSensors,
    {
      findReleaseStatus: () => setup.release ?? null,
    } as unknown as SystemStatusService,
  );
}

function admittedNodes(rows: { slug: string }[] = []): Repository<NodeEntity> {
  return {
    find: async () => rows.map((row) => ({ slug: row.slug })),
  } as unknown as Repository<NodeEntity>;
}

const SOURCE_THAT_CANNOT_BE_READ: ReleaseStatus = {
  runningVersion: '0.4.0',
  available: null,
  isNewerAvailable: false,
  sourceProblem:
    'could not reach http://127.0.0.1:8642/release/InRelease: fetch failed',
  readAt: NOW.toISOString(),
  mirrorSync: {
    outcome: 'failed',
    message: 'Could not download https://api.github.com/: no route to host',
    attemptedAt: NOW.toISOString(),
    lastSyncedAt: null,
  },
  lastUpgrade: null,
  isUpgradeRunning: false,
  pendingUpgrade: null,
  upgradeUnit: null,
  unitFirstUpgrade: null,
};

describe('HealthService', () => {
  it('carries the release status beside the running version', async () => {
    const report = await makeService({
      release: SOURCE_THAT_CANNOT_BE_READ,
    }).check();
    expect(report.release).toEqual(SOURCE_THAT_CANNOT_BE_READ);
  });

  // A relay or the hub acts on the verdict; a mirror that cannot sync is no reason to.
  it('stays ok when the apt source cannot be read and the mirror has failed', async () => {
    const report = await makeService({
      release: SOURCE_THAT_CANNOT_BE_READ,
    }).check();
    expect(report.status).toBe('ok');
    expect(report.problems).toEqual([]);
  });

  it('carries the release status even without its database', async () => {
    const report = await makeService({
      isDatabaseUp: false,
      release: SOURCE_THAT_CANNOT_BE_READ,
    }).check();
    expect(report.release).toEqual(SOURCE_THAT_CANNOT_BE_READ);
  });

  it('is ok when the database, the readings and the engine are all current', async () => {
    const report = await makeService().check();
    expect(report).toMatchObject({
      status: 'ok',
      db: true,
      nodes: { total: 2, online: 2, pending: 0 },
      problems: [],
    });
    expect(report.readings.ageSeconds).toBe(0);
    expect(report.rules.ageSeconds).toBe(0);
  });

  it('says it is production unless configured with another name', async () => {
    expect((await makeService().check()).environment).toBe('production');
  });

  it('names its virtual environment, with or without its database', async () => {
    const staging = await makeService({ environment: 'staging' }).check();
    const stagingWithoutDatabase = await makeService({
      environment: 'staging',
      isDatabaseUp: false,
    }).check();
    expect(staging.environment).toBe('staging');
    expect(stagingWithoutDatabase.environment).toBe('staging');
  });

  it('is degraded when readings have stopped arriving', async () => {
    const report = await makeService({
      latestReading: new Date('2026-01-10T11:50:00Z'),
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContainEqual(expect.stringContaining('600s old'));
  });

  it('is degraded when the rules engine has stopped evaluating', async () => {
    const stale = evaluation({ evaluatedAt: '2026-01-10T11:55:00Z' });
    const report = await makeService({ evaluations: [stale] }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContainEqual(expect.stringContaining('300s ago'));
  });

  it('is degraded before the engine has ever run', async () => {
    const report = await makeService({ evaluations: [] }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContainEqual(
      'the rules engine has not evaluated yet',
    );
  });

  it('is degraded when no reading has ever been persisted', async () => {
    const report = await makeService({ latestReading: null }).check();
    expect(report.status).toBe('degraded');
    expect(report.readings).toEqual({ latestAt: null, ageSeconds: null });
  });

  // A failing zone is a heater nobody is controlling; the reason belongs in the message.
  it('names a zone that is not being evaluated, and why', async () => {
    const report = await makeService({
      failingZones: new Map([
        [
          'pumphouse',
          'invalid rules_config: rules.heater.onAtC must be a number',
        ],
      ]),
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContain(
      'zone "pumphouse" is not being evaluated: invalid rules_config: rules.heater.onAtC must be a number',
    );
  });

  // A welded relay looks like a burner that obeyed, so this is the only place anyone hears of it.
  it('names a burner still running after its off command, and is degraded', async () => {
    const report = await makeService({
      stuckOnControls: [
        {
          zoneSlug: 'greenhouse',
          zoneName: 'Greenhouse',
          role: DeviceRole.Co2Generator,
          turnedOffAt: '2026-01-10T11:55:00.000Z',
          metric: 'co2',
          risenBy: 45.4,
        },
      ],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContain(
      'co2_generator in zone "greenhouse" is still running after it was turned off at 2026-01-10T11:55:00.000Z: CO2 has risen 45 ppm over the last 1 min',
    );
  });

  // A burner whose flame is out looks, to the relay, like one that is heating.
  it('names a burner that has run without its zone rising, and is degraded', async () => {
    const report = await makeService({
      noProgressControls: [
        {
          zoneSlug: 'greenhouse',
          zoneName: 'Greenhouse',
          role: DeviceRole.Co2Generator,
          turnedOnAt: '2026-01-10T09:45:00.000Z',
          metric: 'temperature',
          risenBy: -0.312,
        },
      ],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toContain(
      'co2_generator in zone "greenhouse" has run since 2026-01-10T09:45:00.000Z without its zone rising: temperature has fallen 0.3 °C over the last 10 min',
    );
  });

  it('says how little CO2 rose by day under a burner that runs without its zone rising', async () => {
    const report = await makeService({
      noProgressControls: [
        {
          zoneSlug: 'greenhouse',
          zoneName: 'Greenhouse',
          role: DeviceRole.Co2Generator,
          turnedOnAt: '2026-01-10T11:45:00.000Z',
          metric: 'co2',
          risenBy: 4.4,
        },
      ],
    }).check();
    expect(report.problems).toContain(
      'co2_generator in zone "greenhouse" has run since 2026-01-10T11:45:00.000Z without its zone rising: CO2 has risen only 4 ppm over the last 5 min',
    );
  });

  // With `min` the rule carries on without a dead probe, so this is the only place it is named.
  it('names a sensor that has gone quiet beside ones that have not', async () => {
    const report = await makeService({
      latestReadingPerSensor: [
        { slug: 'pumphouse', sensorId: 'air', latest: NOW },
        {
          slug: 'pumphouse',
          sensorId: 'pipes',
          latest: new Date(NOW.getTime() - 600_000),
        },
      ],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toEqual([
      'sensor pumphouse/pipes has not reported for 600s',
    ]);
  });

  it('names a sensor with no reading in the last day while its node says why', async () => {
    const report = await makeService({
      refusals: [
        { slug: 'pumphouse', sensorId: 'pipes', reason: 'PROBE_MISSING' },
      ],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.problems).toEqual([
      'sensor pumphouse/pipes has not reported in the last day: PROBE_MISSING',
    ]);
  });

  it('does not name a sensor that is merely between samples', async () => {
    const report = await makeService({
      latestReadingPerSensor: [
        {
          slug: 'pumphouse',
          sensorId: 'pipes',
          latest: new Date(NOW.getTime() - 120_000),
        },
      ],
    }).check();
    expect(report.problems).toEqual([]);
  });

  it('surfaces stale sensors, which is the banner condition', async () => {
    const report = await makeService({
      evaluations: [evaluation({ staleRoles: [DeviceRole.Co2Generator] })],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.rules.staleRoles).toEqual([DeviceRole.Co2Generator]);
  });

  // Two zones can each have a heater, so the role alone does not say which one lost its readings.
  it('names the zone whose roles are stale', async () => {
    const report = await makeService({
      evaluations: [
        evaluation({ zoneSlug: 'pumphouse', staleRoles: [DeviceRole.Heater] }),
      ],
    }).check();
    expect(report.problems).toContainEqual(
      'stale sensors in zone "pumphouse" for: heater',
    );
  });

  // Worded apart from stale, so the fix reads as "put a sensor in the zone", not "look at a node".
  it('calls a zone with no sensor for a role it owns degraded, and names it', async () => {
    const report = await makeService({
      evaluations: [
        evaluation({
          zoneSlug: 'pumphouse',
          rolesWithNoSensor: [DeviceRole.Heater],
        }),
      ],
    }).check();
    expect(report.status).toBe('degraded');
    expect(report.rules.rolesWithNoSensor).toEqual([DeviceRole.Heater]);
    expect(report.rules.staleRoles).toEqual([]);
    expect(report.problems).toContainEqual(
      'no sensor in zone "pumphouse" for: heater',
    );
  });

  it('reports a pending node without calling the system degraded', async () => {
    const report = await makeService({
      counts: { total: 3, online: 3, pending: 1 },
    }).check();
    expect(report.status).toBe('ok');
    expect(report.problems).toContainEqual('1 node(s) awaiting admission');
  });

  it('reports no release or product version when run from a checkout', async () => {
    const report = await makeService().check();
    expect(report).toMatchObject({ releaseId: null, productVersion: null });
  });

  it('reports the hub contract it speaks, so a hub can tell what it may use', async () => {
    const report = await makeService().check();
    expect(report.hubContract).toBe(formatHubContract(HUB_CONTRACT));
  });

  it('reports the hub contract even when the database is unreachable', async () => {
    const report = await makeService({ isDatabaseUp: false }).check();
    expect(report.hubContract).toBe(formatHubContract(HUB_CONTRACT));
  });

  // The caller is trying to find out what broke; a 500 tells them nothing.
  it('reports what is knowable when the database is unreachable', async () => {
    const report = await makeService({ isDatabaseUp: false }).check();
    expect(report).toMatchObject({
      status: 'degraded',
      db: false,
      problems: ['database unreachable'],
    });
    expect(report.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});

// A divergence means something upstream already failed, and this is what non-browsers poll.
describe('HealthService divergence reporting', () => {
  function loggedAt(at: Date, isExplainedByReboot = false): DivergenceLog {
    const log = new DivergenceLog();
    log.record({
      deviceName: 'CO2 Generator',
      nodeId: 'elantris',
      pin: 5,
      isHardwareOn: false,
      reason: 'hardware reports de-energised, the row said on',
      isExplainedByReboot,
      at,
    });
    return log;
  }

  it('reports a recent divergence and calls the system degraded', async () => {
    const health = await makeService({
      divergences: loggedAt(new Date(NOW.getTime() - 60_000)),
    }).check();
    expect(health.problems).toContainEqual(
      expect.stringContaining('CO2 Generator'),
    );
    expect(health.status).toBe('degraded');
  });

  // An overnight failsafe must still be reported in the morning.
  it('still reports one from eight hours ago', async () => {
    const health = await makeService({
      divergences: loggedAt(new Date(NOW.getTime() - 8 * 3600_000)),
    }).check();
    expect(health.problems).toContainEqual(
      expect.stringContaining('divergence'),
    );
  });

  it('leaves out the fail-safe a node claimed as it restarted', async () => {
    const health = await makeService({
      divergences: loggedAt(new Date(NOW.getTime() - 60_000), true),
    }).check();
    expect(health.problems).not.toContainEqual(
      expect.stringContaining('divergence'),
    );
  });

  it('lets one age out rather than reporting it forever', async () => {
    const health = await makeService({
      divergences: loggedAt(new Date(NOW.getTime() - 25 * 3600_000)),
    }).check();
    expect(health.problems).not.toContainEqual(
      expect.stringContaining('divergence'),
    );
  });
});

describe('HealthService timezone agreement', () => {
  it('calls the system degraded when Node and the OS disagree on local time', async () => {
    const health = await makeService({
      timezoneDisagreements: [
        {
          timezone: 'America/Vancouver',
          serverOffset: '-08:00',
          systemOffset: '-07:00',
        },
      ],
    }).check();
    expect(health.status).toBe('degraded');
    expect(health.problems).toContain(
      'Node and the OS disagree on local time in America/Vancouver: Node says -08:00, the OS says -07:00',
    );
  });
});
