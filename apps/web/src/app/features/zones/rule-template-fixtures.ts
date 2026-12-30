import { DeviceRole, type RuleTemplate } from '@tempestas/domain';

export const FROST_PROTECTION: RuleTemplate = {
  id: 'frost-protection',
  displayName: 'Frost protection',
  summary: 'A heater and heat tape that keep pipes from freezing.',
  rulesConfig: {
    enabledRoles: [DeviceRole.Heater, DeviceRole.HeatTape],
    sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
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
  summary: 'A propane CO₂ generator that is the frost heater by night.',
  rulesConfig: {
    enabledRoles: [DeviceRole.Co2Generator],
    sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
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

export const RULE_TEMPLATES = [FROST_PROTECTION, GREENHOUSE_CO2];
