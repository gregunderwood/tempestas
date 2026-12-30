import {
  type DayNightStats,
  formatHubContract,
  HUB_CONTRACT,
  type HealthReport,
  NO_CONFIGURATION_SUMMARY,
  NO_UPDATE_SUMMARY,
  type Node,
  NodeKind,
  NodeStatus,
  type Reading,
  type Zone,
  type ZoneHistoryReport,
} from '@tempestas/domain';

// Made up, like every name in a public capture.
const NODE_SLUG = 'north-pi';
const SENSOR_ID = 'scd4x';
const ZONE_ID = 'zone-greenhouse';
const SAMPLE_INTERVAL_MS = 10_000;
const BASE_TEMPERATURE = 21.4;
const BASE_HUMIDITY = 58;
const BASE_CO2 = 812;
const TEMPERATURE_STEP = 0.1;
const CO2_STEP = 3;
const STEPS_BEFORE_REPEATING = 10;
const RELEASE_SIGNED_AT = '2026-12-20T18:00:00.000Z';

/** What the fake leader says about itself in its health report, changeable while it runs. */
export interface FakeLeaderHealth {
  /** Null as for a leader run from a checkout. */
  productVersion: string | null;
  /** The newer release its apt source offers; null when it offers nothing newer. */
  availableRelease: string | null;
  reportedFields: FakeLeaderReportedFields;
}

/**
 * Which hub-contract fields its report carries, as the releases that shipped them did: none before
 * v0.4.0, hubContract alone in v0.4.0, and release beside it from the release after.
 */
export type FakeLeaderReportedFields =
  'none' | 'hub-contract' | 'hub-contract-and-release';

export const DEFAULT_FAKE_LEADER_HEALTH: FakeLeaderHealth = {
  productVersion: '0.4.0',
  availableRelease: null,
  reportedFields: 'hub-contract-and-release',
};

type UnnumberedHealthReport = Omit<HealthReport, 'hubContract' | 'release'>;
type ReleaselessHealthReport = Omit<HealthReport, 'release'>;

function buildNode(): Node {
  return {
    id: `node-${NODE_SLUG}`,
    slug: NODE_SLUG,
    displayName: 'Greenhouse controller',
    location: 'Greenhouse',
    kind: NodeKind.RaspberryPi,
    status: NodeStatus.Admitted,
    isController: true,
    online: true,
    lastSeenAt: null,
    agentName: 'agent-linux',
    agentVersion: '1.0.0',
    availableUpdate: null,
    updateSummary: NO_UPDATE_SUMMARY,
    configuration: NO_CONFIGURATION_SUMMARY,
    contractStanding: 'current',
    capabilities: {
      contractVersion: 1,
      sensors: [
        {
          sensorId: SENSOR_ID,
          kind: 'scd4x',
          metrics: ['temperature', 'humidity', 'co2'],
          sampleIntervalMs: SAMPLE_INTERVAL_MS,
        },
      ],
      hasRtc: true,
    },
    zoneId: ZONE_ID,
    deviceCount: 0,
    latestReadingAt: null,
    board: null,
    lastReboot: null,
  };
}

function buildZone(): Zone {
  return {
    id: ZONE_ID,
    slug: 'greenhouse',
    displayName: 'Greenhouse',
    updatedAt: '2026-11-01T00:00:00.000Z',
    rulesConfig: {
      enabledRoles: [],
      sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
      rules: {},
      timezone: 'America/Vancouver',
    },
  };
}

function buildDayNightStats(): DayNightStats {
  return {
    periods: [],
    nextBoundary: null,
    daylight: {
      startTime: '06:30',
      endTime: '18:30',
      timezone: 'America/Vancouver',
    },
  };
}

function buildZoneHistory(): ZoneHistoryReport {
  return {
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-02T00:00:00.000Z',
    zones: [{ zoneId: ZONE_ID, probes: [], devices: [] }],
  };
}

/** A healthy leader's report, shaped as the release it pretends to run would shape it. */
export function buildFakeHealthReport(
  health: FakeLeaderHealth,
  now: Date,
): HealthReport | ReleaselessHealthReport | UnnumberedHealthReport {
  const unnumberedReport: UnnumberedHealthReport = {
    status: 'ok',
    db: true,
    environment: 'production',
    releaseId: health.productVersion,
    productVersion: health.productVersion,
    uptimeSeconds: 3_600,
    nodes: { total: 1, online: 1, pending: 0 },
    readings: { latestAt: now.toISOString(), ageSeconds: 3 },
    rules: {
      lastEvaluationAt: now.toISOString(),
      ageSeconds: 5,
      staleRoles: [],
      rolesWithNoSensor: [],
    },
    problems: [],
  };
  if (health.reportedFields === 'none') {
    return unnumberedReport;
  }
  const releaselessReport: ReleaselessHealthReport = {
    ...unnumberedReport,
    hubContract: formatHubContract(HUB_CONTRACT),
  };
  if (health.reportedFields === 'hub-contract') {
    return releaselessReport;
  }
  return { ...releaselessReport, release: buildReleaseStatus(health, now) };
}

function buildReleaseStatus(
  health: FakeLeaderHealth,
  now: Date,
): HealthReport['release'] {
  const offeredVersion = health.availableRelease ?? health.productVersion;
  return {
    runningVersion: health.productVersion,
    available: offeredVersion
      ? {
          version: offeredVersion,
          signedAt: RELEASE_SIGNED_AT,
          notes: null,
          packages: [],
          hubContractRange: null,
        }
      : null,
    isNewerAvailable: health.availableRelease !== null,
    sourceProblem: null,
    readAt: now.toISOString(),
    mirrorSync: null,
    lastUpgrade: null,
    isUpgradeRunning: false,
    pendingUpgrade: null,
    upgradeUnit: null,
    unitFirstUpgrade: null,
  };
}

/** What the dashboard asks for as it loads, answered as an empty but well-formed greenhouse. */
export function buildFakeLeaderAnswers(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['/api/nodes', [buildNode()]],
    ['/api/devices', []],
    ['/api/zones', [buildZone()]],
    ['/api/zone-history', buildZoneHistory()],
    ['/api/readings/latest', []],
    ['/api/readings', []],
    ['/api/readings/stats/day-night', buildDayNightStats()],
    ['/api/rules/latest-cycle', { cycle: null }],
    ['/api/rules/last-evaluation', []],
  ]);
}

/** The reading pushed as the step-th one: it moves a little each time, so a watcher can see it change. */
export function buildFakeReading(step: number, now: Date): Reading {
  const offset = step % STEPS_BEFORE_REPEATING;
  return {
    id: `reading-${step}`,
    nodeId: NODE_SLUG,
    sensorId: SENSOR_ID,
    temperature: Number(
      (BASE_TEMPERATURE + offset * TEMPERATURE_STEP).toFixed(1),
    ),
    humidity: BASE_HUMIDITY,
    co2: BASE_CO2 + offset * CO2_STEP,
    createdAt: now.toISOString(),
  };
}
