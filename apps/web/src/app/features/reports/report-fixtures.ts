import {
  DeviceRole,
  type Co2EnrichmentReport,
  type DeviceRuntime,
  type EquipmentRuntimeReport,
  type FreezeMarginReport,
  type NodeHealthReport,
  type Reading,
  type RulesCycle,
  type TimeInRangeReport,
  type ZoneCo2Enrichment,
  type ZoneFreezeMargin,
  type ZoneTimeInRange,
} from '@tempestas/domain';

export function burnerRuntime(
  overrides: Partial<DeviceRuntime> = {},
): DeviceRuntime {
  return {
    deviceId: 'burner',
    deviceName: 'CO2 burner',
    role: DeviceRole.Co2Generator,
    nodeId: 'elantris',
    zoneId: 'greenhouse',
    timezone: 'America/Vancouver',
    addedAt: '2026-01-01T00:00:00.000Z',
    days: [
      {
        date: '2026-09-08',
        hoursOn: 3,
        hoursOff: 20,
        hoursUnknown: 1,
        starts: 6,
        shortestRunMinutes: 4,
        hasRunCappedAtLastSeen: false,
        isBeforeDeviceAdded: false,
        propaneLitres: null,
      },
      {
        date: '2026-09-09',
        hoursOn: 1,
        hoursOff: 10,
        hoursUnknown: 0,
        starts: 2,
        shortestRunMinutes: 12,
        hasRunCappedAtLastSeen: false,
        isBeforeDeviceAdded: false,
        propaneLitres: null,
      },
    ],
    totalHoursOn: 4,
    totalStarts: 8,
    totalHoursUnknown: 1,
    inputBtuPerHour: null,
    totalPropaneLitres: null,
    ...overrides,
  };
}

export function ratedBurnerRuntime(): DeviceRuntime {
  const unrated = burnerRuntime();
  return {
    ...unrated,
    inputBtuPerHour: 40_000,
    days: [
      { ...unrated.days[0], propaneLitres: 5 },
      { ...unrated.days[1], propaneLitres: 5 / 3 },
    ],
    totalPropaneLitres: 20 / 3,
  };
}

export function runtimeReport(
  devices: DeviceRuntime[],
): EquipmentRuntimeReport {
  return { days: 2, generatedAt: '2026-09-09T19:00:00Z', devices };
}

export function pumphouseFreezeMargin(): ZoneFreezeMargin {
  return {
    zoneId: 'pumphouse-zone',
    zoneSlug: 'pumphouse',
    zoneName: 'Pumphouse',
    timezone: 'America/Edmonton',
    nodeIds: ['patji'],
    warningBelowC: 3,
    isWarningFromRules: true,
    nights: [
      {
        from: '2026-09-09T00:30:00.000Z',
        to: '2026-09-09T12:30:00.000Z',
        inProgress: false,
        coldest: {
          temperatureC: 1.2,
          at: '2026-09-09T11:00:00.000Z',
          nodeId: 'patji',
          sensorId: 'pipe',
        },
        heating: [
          {
            deviceId: 'heater',
            deviceName: 'Heater',
            role: DeviceRole.Heater,
            state: 'off',
            onBelowC: 3,
            isOnBelowFromRule: true,
            isHeatOwed: true,
          },
        ],
        hoursBelowWarning: 3,
        hoursWithReadings: 12,
        concern: 'heat-off-while-cold',
      },
    ],
  };
}

export function freezeMarginReport(
  zones: ZoneFreezeMargin[],
): FreezeMarginReport {
  return {
    nights: 30,
    generatedAt: '2026-09-09T19:00:00Z',
    zones,
  };
}

export function latestReading(nodeId: string): Reading {
  return {
    id: `${nodeId}-reading`,
    nodeId,
    sensorId: 'pipe',
    temperature: 1,
    humidity: null,
    co2: null,
    createdAt: '2026-09-09T19:00:00Z',
  };
}

export function greenhouseTimeInRange(): ZoneTimeInRange {
  return {
    zoneId: 'greenhouse-zone',
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    timezone: 'America/Edmonton',
    nodeIds: ['elantris'],
    lowerBounds: [],
    upperBounds: [
      { role: DeviceRole.ExhaustFan, setpointC: 30, sensorSource: 'mean' },
    ],
    periods: [
      {
        kind: 'day',
        from: '2026-09-09T12:30:00.000Z',
        to: '2026-09-10T00:30:00.000Z',
        inProgress: false,
        hoursBelow: 0,
        hoursInRange: 9,
        hoursAbove: 3,
        hoursWithoutReadings: 0,
        extremes: {
          temperature: {
            value: 33.4,
            at: '2026-09-09T21:00:00.000Z',
            nodeId: 'elantris',
            sensorId: 'scd41',
          },
          humidity: null,
          co2: {
            value: 1450,
            at: '2026-09-09T15:00:00.000Z',
            nodeId: 'elantris',
            sensorId: 'scd41',
          },
        },
      },
    ],
  };
}

export function nodeHealthReport(): NodeHealthReport {
  return {
    days: 30,
    generatedAt: '2026-09-09T19:00:00Z',
    nodes: [
      {
        nodeId: 'patji',
        nodeName: 'Pumphouse Pi',
        timezone: 'America/Edmonton',
        hasSensors: true,
        firstReadingAt: '2026-08-10T19:00:00Z',
        gaps: [
          {
            from: '2026-09-01T07:30:00.000Z',
            to: '2026-09-01T11:00:00.000Z',
            minutes: 210,
            isOngoing: false,
          },
        ],
        reboots: [{ at: '2026-09-01T11:00:00.000Z' }],
        versionChanges: [],
      },
    ],
    zones: [
      {
        zoneId: 'pumphouse',
        zoneName: 'Pumphouse',
        timezone: 'America/Edmonton',
        periods: [
          {
            role: DeviceRole.Heater,
            policy: 'on',
            startedAt: '2026-09-01T07:35:00.000Z',
            endedAt: '2026-09-01T11:00:00.000Z',
          },
        ],
      },
    ],
  };
}

export function heaterCycle(reason: 'sensor-stale' | 'dead-band'): RulesCycle {
  return {
    at: '2026-09-09T19:00:00.000Z',
    failingZones: [],
    evaluations: [
      {
        zoneId: 'pumphouse',
        zoneSlug: 'pumphouse',
        evaluatedAt: '2026-09-09T19:00:00.000Z',
        minutesSinceMidnightLocal: 780,
        localTime: '13:00',
        timezone: 'America/Edmonton',
        enabledRoles: [DeviceRole.Heater],
        climateByRole: {},
        staleRoles: reason === 'sensor-stale' ? [DeviceRole.Heater] : [],
        rolesWithNoSensor: [],
        decisions: [
          {
            role: DeviceRole.Heater,
            desired: 'noop',
            reason,
            sourceNodeIds: ['patji'],
            dispatched: [],
          },
        ],
      },
    ],
  };
}

export function timeInRangeReport(zones: ZoneTimeInRange[]): TimeInRangeReport {
  return { days: 30, generatedAt: '2026-09-09T19:00:00Z', zones };
}

export function greenhouseCo2Enrichment(): ZoneCo2Enrichment {
  return {
    zoneId: 'greenhouse-zone',
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    timezone: 'America/Edmonton',
    nodeIds: ['elantris'],
    targetPpm: 1400,
    sensorSource: 'mean',
    hasExhaustFan: false,
    days: [
      {
        from: '2026-09-09T12:30:00.000Z',
        to: '2026-09-10T00:30:00.000Z',
        inProgress: false,
        averageCo2Ppm: 1320,
        hoursWithReadings: 12,
        hoursBelowTarget: 5,
        generator: { hoursOn: 3.5, hoursUnknown: 0 },
        exhaustWhileGeneratorOn: null,
      },
    ],
  };
}

export function co2EnrichmentReport(
  zones: ZoneCo2Enrichment[],
): Co2EnrichmentReport {
  return { days: 30, generatedAt: '2026-09-09T19:00:00Z', zones };
}
