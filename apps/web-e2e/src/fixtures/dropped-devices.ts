import {
  ApiErrorCode,
  DeviceRole,
  type ApiError,
  type AppliedRuleTemplate,
  type Device,
  type HeatNotConfirmedOnDetails,
  type RuleTemplate,
  type Zone,
} from '@tempestas/domain';
import { buildZone, NODE_SLUG } from './greenhouse';

export const BURNER_NAME = 'CO₂ burner';
export const HEATER_NAME = 'Pumphouse heater';
export const PUMPHOUSE_DISPLAY_NAME = 'Pumphouse';
const HEATER_REST_SECONDS = 300;
const TWO_MINUTES_MILLISECONDS = 120_000;

export const FROST_PROTECTION: RuleTemplate = {
  id: 'frost-protection',
  displayName: 'Frost protection',
  summary:
    'A heater and heat tape that keep pipes from freezing, read from the coldest probe, and run when the probes go quiet.',
  rulesConfig: {
    enabledRoles: [DeviceRole.Heater, DeviceRole.HeatTape],
    sensorPolicy: {
      default: { source: 'min', maxAgeMs: TWO_MINUTES_MILLISECONDS },
    },
    rules: {
      heat_tape: {
        kind: 'thermostat',
        mode: 'heat',
        onAtC: 4,
        offAtC: 6,
        onStale: 'on',
      },
      heater: {
        kind: 'thermostat',
        mode: 'heat',
        onAtC: 2,
        offAtC: 5,
        onStale: 'on',
      },
    },
  },
};

export const GREENHOUSE_CO2: RuleTemplate = {
  id: 'greenhouse-co2',
  displayName: 'Greenhouse CO₂',
  summary:
    'A propane CO₂ generator that enriches by day and is the frost heater by night, read from the mean of the zone’s probes.',
  rulesConfig: {
    enabledRoles: [DeviceRole.Co2Generator],
    sensorPolicy: {
      default: { source: 'mean', maxAgeMs: TWO_MINUTES_MILLISECONDS },
    },
    daylight: { start: '06:30', end: '18:30' },
    rules: {
      co2_generator: {
        kind: 'co2-burner',
        dayOffAtC: 28,
        nightOnBelowC: 3,
        co2OnPpm: 1400,
        co2OffPpm: 1500,
        onStale: 'hold',
      },
    },
  },
};

export function buildGreenhouseDrivingItsBurner(): Zone {
  const greenhouse = buildZone();
  return {
    ...greenhouse,
    rulesConfig: {
      ...GREENHOUSE_CO2.rulesConfig,
      timezone: greenhouse.rulesConfig.timezone,
    },
  };
}

export function buildPumphouseDrivingItsHeater(): Zone {
  return {
    ...buildZone(),
    id: 'zone-pumphouse',
    slug: 'pumphouse',
    displayName: PUMPHOUSE_DISPLAY_NAME,
    rulesConfig: {
      ...FROST_PROTECTION.rulesConfig,
      timezone: buildZone().rulesConfig.timezone,
    },
  };
}

export function buildRunningBurner(now: Date): Device {
  return {
    ...buildRelay(BURNER_NAME, DeviceRole.Co2Generator),
    zoneId: 'zone-greenhouse',
    gpio: 5,
    onAt: now.toISOString(),
    isOn: true,
    canTurnOn: false,
  };
}

export function buildRestingHeater(now: Date): Device {
  return {
    ...buildRelay(HEATER_NAME, DeviceRole.Heater),
    zoneId: 'zone-pumphouse',
    gpio: 6,
    onDelayDuration: HEATER_REST_SECONDS,
    onAt: new Date(now.getTime() - TWO_MINUTES_MILLISECONDS).toISOString(),
    offAt: now.toISOString(),
    canTurnOn: false,
    canTurnOnAt: findRestEnd(now),
  };
}

export function buildAppliedWithBurnerNotConfirmedOff(
  now: Date,
): AppliedRuleTemplate {
  const zone = buildGreenhouseDrivingItsBurner();
  const rulesConfigAfter = {
    ...FROST_PROTECTION.rulesConfig,
    timezone: zone.rulesConfig.timezone,
  };
  return {
    zone: {
      ...zone,
      rulesConfig: rulesConfigAfter,
      updatedAt: now.toISOString(),
    },
    change: {
      id: 'change-1',
      zoneId: zone.id,
      template: FROST_PROTECTION.id,
      templateName: FROST_PROTECTION.displayName,
      rulesConfigBefore: zone.rulesConfig,
      rulesConfigAfter,
      changedFrom: '192.0.2.20',
      changedAt: now.toISOString(),
    },
    droppedDevices: [
      {
        deviceId: BURNER_NAME,
        deviceName: BURNER_NAME,
        role: DeviceRole.Co2Generator,
        outcome: 'not-confirmed-off',
        reason: `Agent "${NODE_SLUG}" is offline; its last will has fired`,
      },
    ],
  };
}

export function buildHeatNotConfirmedOnRefusal(now: Date): ApiError {
  const reason = `${HEATER_NAME} is within its minimum-off time`;
  const details: HeatNotConfirmedOnDetails = {
    devices: [
      {
        deviceId: HEATER_NAME,
        deviceName: HEATER_NAME,
        role: DeviceRole.Heater,
        reason,
        canTurnOnAt: findRestEnd(now),
      },
    ],
    switchedOn: [],
  };
  return {
    code: ApiErrorCode.HeatNotConfirmedOn,
    message: `${GREENHOUSE_CO2.displayName} was not applied to ${PUMPHOUSE_DISPLAY_NAME}, because heat it stops driving is not confirmed on. ${HEATER_NAME}: ${reason}.`,
    details: { ...details },
  };
}

function findRestEnd(restingSince: Date): string {
  return new Date(
    restingSince.getTime() + HEATER_REST_SECONDS * 1000,
  ).toISOString();
}

function buildRelay(name: string, role: DeviceRole): Device {
  return {
    id: name,
    nodeId: NODE_SLUG,
    zoneId: '',
    name,
    description: null,
    gpio: 0,
    onDelayDuration: 0,
    onAt: null,
    offAt: null,
    onLevel: 0,
    isOnWhenCutOff: null,
    rulesEnabled: true,
    role,
    inputBtuPerHour: null,
    isOn: false,
    canTurnOn: true,
    canTurnOnAt: null,
  };
}
