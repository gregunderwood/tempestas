import {
  type DayNightStats,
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

function buildNode(): Node {
  return {
    id: `node-${NODE_SLUG}`,
    slug: NODE_SLUG,
    displayName: 'Greenhouse controller',
    location: 'Greenhouse',
    kind: NodeKind.RaspberryPi,
    status: NodeStatus.Admitted,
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

/** What the dashboard asks for as it loads, answered as an empty but well-formed greenhouse. */
export function buildFakeLeaderAnswers(): ReadonlyMap<string, unknown> {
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
