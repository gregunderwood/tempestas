import {
  MachineKind,
  DeviceRole,
  NodeKind,
  NodeStatus,
  WaitingMachineState,
  type AddedMachine,
  type MachineKindOffer,
  type DayNightStats,
  type Device,
  type HubSiteContext,
  type Node,
  type Reading,
  type ReleaseStatus,
  type StuckOnControl,
  type SystemStatus,
  type Zone,
  type ZoneHistoryReport,
  NO_CONFIGURATION_SUMMARY,
  NO_UPDATE_SUMMARY,
} from '@tempestas/domain';

export const NODE_SLUG = 'north-pi';
export const NODE_DISPLAY_NAME = 'Greenhouse controller';
export const ZONE_DISPLAY_NAME = 'Greenhouse';
const SENSOR_ID = 'scd4x';
export const PROBE_SENSOR_ID = 'bench-probe';
export const PROBE_OUT_REASON_WORDS = 'not found on the 1-wire bus';
export const LONG_OUT_PROBE_SENSOR_ID = 'floor-probe';
export const LONG_OUT_REASON_WORDS = 'could not be read over the 1-wire bus';
const PROBE_QUIET_FOR_MILLISECONDS = 14 * 60_000;
export const STUCK_ON_HEADLINE =
  'Greenhouse: CO₂ generator still running after it was turned off';
const BURNER_TURNED_OFF_MILLISECONDS_AGO = 4 * 60_000;
const BURNER_CO2_RISE_PPM = 46;
const JOIN_CODE_LIFETIME_MS = 15 * 60_000;

export function buildNode(): Node {
  return {
    id: `node-${NODE_SLUG}`,
    slug: NODE_SLUG,
    displayName: NODE_DISPLAY_NAME,
    location: 'Greenhouse',
    kind: NodeKind.RaspberryPi,
    isController: true,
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
          sampleIntervalMs: 10_000,
        },
        {
          sensorId: PROBE_SENSOR_ID,
          kind: 'ds18b20',
          metrics: ['temperature'],
          sampleIntervalMs: 10_000,
        },
        {
          sensorId: LONG_OUT_PROBE_SENSOR_ID,
          kind: 'ds18b20',
          metrics: ['temperature'],
          sampleIntervalMs: 10_000,
        },
      ],
      hasRtc: true,
    },
    zoneId: 'zone-greenhouse',
    deviceCount: 0,
    latestReadingAt: null,
    board: null,
    lastReboot: null,
  };
}

/** Takes the leader's settings, but its agent predates a dead-man set from the web. */
export function buildNodeOnOlderAgent(chosenDeadManS: number | null): Node {
  const node = buildNode();
  return {
    ...node,
    agentVersion: '1.6.1',
    availableUpdate: '1.7.0',
    contractStanding: 'behind',
    capabilities: { ...node.capabilities, contractMinor: 6 },
    configuration: {
      ...NO_CONFIGURATION_SUMMARY,
      takesConfig: true,
      sensor: { kind: 'scd4x' },
      lines: [
        {
          deviceId: 'device-heater',
          deviceName: 'Heater',
          pin: 5,
          onLevel: 1,
          isOnWhenCutOff: true,
          failsafe: 1,
        },
        {
          deviceId: 'device-heat-tape',
          deviceName: 'Heat tape',
          pin: 6,
          onLevel: 1,
          isOnWhenCutOff: true,
          failsafe: 1,
        },
      ],
      deadMan: { chosenS: chosenDeadManS, runningS: null, isSettable: false },
    },
  };
}

export function buildPendingNode(): Node {
  return {
    ...buildNode(),
    isController: false,
    id: 'node-south-pi',
    slug: 'south-pi',
    displayName: 'south-pi',
    location: null,
    status: NodeStatus.Pending,
    zoneId: null,
  };
}

const RUNNING_DEVICE_ON_AT = '2026-12-27T08:00:00.000Z';
const IDLE_DEVICE_OFF_AT = '2026-12-27T07:30:00.000Z';

export function buildRunningDevice(): Device {
  return {
    ...buildIdleDevice(),
    id: 'device-exhaust-fan',
    name: 'Exhaust fan',
    gpio: 20,
    role: DeviceRole.ExhaustFan,
    onAt: RUNNING_DEVICE_ON_AT,
    offAt: null,
    isOn: true,
    canTurnOn: false,
  };
}

export function buildIdleDevice(): Device {
  return {
    id: 'device-heater',
    nodeId: NODE_SLUG,
    zoneId: 'zone-greenhouse',
    name: 'Heater',
    description: null,
    gpio: 21,
    onDelayDuration: 300,
    onAt: null,
    offAt: IDLE_DEVICE_OFF_AT,
    onLevel: 0,
    isOnWhenCutOff: false,
    rulesEnabled: true,
    role: DeviceRole.Heater,
    inputBtuPerHour: null,
    isOn: false,
    canTurnOn: true,
    canTurnOnAt: null,
  };
}

export function buildReading(now: Date): Reading {
  return {
    id: 'reading-1',
    nodeId: NODE_SLUG,
    sensorId: SENSOR_ID,
    temperature: 21.4,
    humidity: 58,
    co2: 812,
    createdAt: now.toISOString(),
  };
}

// The probe's last reading before it dropped off the bus.
export function buildProbeReading(now: Date): Reading {
  return {
    id: 'reading-2',
    nodeId: NODE_SLUG,
    sensorId: PROBE_SENSOR_ID,
    temperature: 18.6,
    humidity: null,
    co2: null,
    createdAt: probeLastReadAt(now),
  };
}

function probeLastReadAt(now: Date): string {
  return new Date(now.getTime() - PROBE_QUIET_FOR_MILLISECONDS).toISOString();
}

export function buildAddedMachine(now: Date): AddedMachine {
  const code = 'K7QM-2XVR-9D4T';
  return {
    machine: {
      id: '0d2f7b0e-6a56-4a51-9f6e-3f3f0f0c8a11',
      name: 'bench-pi',
      kind: MachineKind.Agent,
      state: WaitingMachineState.AwaitingCommand,
      replacesNode: false,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + JOIN_CODE_LIFETIME_MS).toISOString(),
      codeUsedAt: null,
    },
    code,
    command: `curl -fsS http://leader.local:8642/join | sudo sh -s -- ${code}`,
  };
}

export function buildMachineKindOffers(): MachineKindOffer[] {
  return [
    { kind: MachineKind.Agent, label: 'Linux agent', unavailableReason: null },
    {
      kind: MachineKind.AgentAndWebApp,
      label: 'Agent and web app',
      unavailableReason:
        'Not ready yet: a follower’s own web app cannot be set up from here. Add the machine as an agent.',
    },
    {
      kind: MachineKind.Pico,
      label: 'Pico',
      unavailableReason:
        'Not ready yet: a Pico cannot run the join command. Set it up over USB instead, as docs/Infrastructure/MicroPython Agent.md says.',
    },
  ];
}

export function buildSystemStatus(now: Date): SystemStatus {
  return {
    at: now.toISOString(),
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors: [
      {
        nodeId: NODE_SLUG,
        sensorId: PROBE_SENSOR_ID,
        lastReadingAt: probeLastReadAt(now),
        reason: 'PROBE_MISSING',
      },
      {
        nodeId: NODE_SLUG,
        sensorId: LONG_OUT_PROBE_SENSOR_ID,
        lastReadingAt: null,
        reason: 'READ_FAILED',
      },
    ],
    staleControls: [],
    stuckOnControls: [],
    nodesOnline: 1,
    nodesTotal: 1,
    nodesPending: 0,
    isLeading: true,
    lastEvaluationAt: null,
    release: buildReleaseStatus(now),
    sentAt: now.toISOString(),
  };
}

// No quiet probes, so the pages show what a follower leaves out and nothing else.
export function buildFollowerStatus(now: Date): SystemStatus {
  return {
    ...buildSystemStatus(now),
    quietSensors: [],
    nodesTotal: 2,
    nodesPending: 1,
    isLeading: false,
    leaderName: 'north-leader',
  };
}

export function buildReleaseStatus(now: Date): ReleaseStatus {
  return {
    runningVersion: '0.4.0',
    available: {
      version: '0.5.0',
      signedAt: now.toISOString(),
      notes: 'Heaters now say why they are on.',
      packages: [
        { name: 'tempestas-agent', version: '1.6.1' },
        { name: 'tempestas-server', version: '0.5.0' },
      ],
      hubContractRange: null,
    },
    isNewerAvailable: true,
    sourceProblem: null,
    readAt: now.toISOString(),
    mirrorSync: {
      outcome: 'synced',
      message:
        'Serving v0.5.0: 2 packages, each checked against its signed index.',
      attemptedAt: now.toISOString(),
      lastSyncedAt: now.toISOString(),
    },
    lastUpgrade: null,
    isUpgradeRunning: false,
    pendingUpgrade: null,
    upgradeUnit: null,
    unitFirstUpgrade: null,
  };
}

export const FAILED_UPGRADE_REASON =
  "E: Version '0.5.0' for 'tempestas-server' was not found";

// apt stops before it changes anything, so the machine still runs what it had; the fake driver's stack has no apt to fail.
export function buildFollowerSystemStatus(now: Date): SystemStatus {
  return { ...buildSystemStatus(now), isLeading: false };
}

export function buildSystemStatusAfterFailedUpgrade(now: Date): SystemStatus {
  const status = buildSystemStatus(now);
  return {
    ...status,
    release: {
      ...buildReleaseStatus(now),
      lastUpgrade: {
        request: 'system-3b1e0c4a',
        release: '0.5.0',
        package: null,
        version: null,
        state: 'failed',
        reason: FAILED_UPGRADE_REASON,
        packages: [
          {
            package: 'tempestas-server',
            previousVersion: '0.4.0',
            version: '0.5.0',
            installedVersion: '0.4.0',
          },
        ],
        updatedAt: now.toISOString(),
      },
    },
  };
}

// v0.4.0's unit's own words for a release request, which it reads as a package named release.
export const OLD_UNIT_REFUSAL_REASON =
  'Only a tempestas package can be upgraded.';

// The server could not read the unit's version, so it asked for the release, and v0.4.0's unit refused it.
export function buildSystemStatusAfterOldUnitRefusal(now: Date): SystemStatus {
  const status = buildSystemStatus(now);
  return {
    ...status,
    release: {
      ...buildReleaseStatus(now),
      upgradeUnit: { version: null, predatesReleaseRequests: false },
      lastUpgrade: {
        request: 'system-3b1e0c4a',
        release: null,
        package: null,
        version: null,
        state: 'refused',
        reason: OLD_UNIT_REFUSAL_REASON,
        packages: [],
        updatedAt: now.toISOString(),
      },
    },
  };
}

export const HUB_SITE_CONTEXT: HubSiteContext = {
  site: { slug: 'north-greenhouse', displayName: 'North greenhouse' },
  allSitesAddress: 'https://hub.tempestas.invalid/sites',
  otherSites: [],
};

// The fake driver's relays always obey, so a burner running against its command is only reached here.
export function buildSystemStatusWithBurnerStuckOn(now: Date): SystemStatus {
  return {
    ...buildSystemStatus(now),
    stuckOnControls: [buildStuckOnBurner(now)],
  };
}

function buildStuckOnBurner(now: Date): StuckOnControl {
  return {
    zoneSlug: 'greenhouse',
    zoneName: ZONE_DISPLAY_NAME,
    role: DeviceRole.Co2Generator,
    turnedOffAt: new Date(
      now.getTime() - BURNER_TURNED_OFF_MILLISECONDS_AGO,
    ).toISOString(),
    metric: 'co2',
    risenBy: BURNER_CO2_RISE_PPM,
  };
}

export function buildZone(): Zone {
  return {
    id: 'zone-greenhouse',
    slug: 'greenhouse',
    displayName: ZONE_DISPLAY_NAME,
    updatedAt: '2026-11-01T00:00:00.000Z',
    rulesConfig: {
      enabledRoles: [],
      sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
      rules: {},
      timezone: 'America/Vancouver',
    },
  };
}

export function buildEmptyDayNightStats(): DayNightStats {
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

export function buildEmptyZoneHistory(): ZoneHistoryReport {
  return {
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-02T00:00:00.000Z',
    zones: [{ zoneId: buildZone().id, probes: [], devices: [] }],
  };
}
