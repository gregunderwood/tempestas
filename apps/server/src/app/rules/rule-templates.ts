import {
  DeviceRole,
  type RuleTemplate,
  type RuleTemplateId,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { parseZoneRulesConfig, type ParsedRulesConfig } from './rules-config';

const TWO_MINUTES_MILLISECONDS = 120_000;

// The pumphouse's posture, docs/Pumphouse.md: both loads fail on, and the coldest probe decides.
const FROST_PROTECTION: RuleTemplate = {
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

// The greenhouse burner as running, docs/Rules and Climate.md: a stale sensor holds, since either way can harm the crop.
const GREENHOUSE_CO2: RuleTemplate = {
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

export const RULE_TEMPLATES: readonly RuleTemplate[] = [
  FROST_PROTECTION,
  GREENHOUSE_CO2,
];

export function findRuleTemplate(
  templateId: RuleTemplateId,
): RuleTemplate | undefined {
  return RULE_TEMPLATES.find((template) => template.id === templateId);
}

// A deep copy, so nothing that edits the saved config can reach back into the template.
export function buildTemplateRulesConfig(
  template: RuleTemplate,
  timezone: string,
): ZoneRulesConfig {
  return structuredClone({ ...template.rulesConfig, timezone });
}

export function parseTemplateRulesConfig(
  template: RuleTemplate,
  timezone: string,
): ParsedRulesConfig {
  return parseZoneRulesConfig(buildTemplateRulesConfig(template, timezone));
}
