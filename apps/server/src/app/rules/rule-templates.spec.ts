import {
  DeviceRole,
  RULE_TEMPLATE_IDS,
  type RuleTemplateId,
} from '@tempestas/domain';
import {
  buildTemplateRulesConfig,
  findRuleTemplate,
  parseTemplateRulesConfig,
  RULE_TEMPLATES,
} from './rule-templates';
import { parseZoneRulesConfig } from './rules-config';

const PUMPHOUSE_TIMEZONE = 'America/Vancouver';

function requireTemplate(templateId: RuleTemplateId) {
  const template = findRuleTemplate(templateId);
  if (!template) throw new Error(`no ${templateId} template`);
  return template;
}

describe('rule templates', () => {
  it('offers one template for each reviewed id, in that order', () => {
    expect(RULE_TEMPLATES.map((template) => template.id)).toEqual([
      ...RULE_TEMPLATE_IDS,
    ]);
  });

  it.each(RULE_TEMPLATE_IDS)(
    '%s holds rules the rules engine accepts',
    (templateId) => {
      const config = buildTemplateRulesConfig(
        requireTemplate(templateId),
        PUMPHOUSE_TIMEZONE,
      );

      expect(parseZoneRulesConfig(config)).toEqual({ ok: true, config });
    },
  );

  it('gives frost protection exactly the pumphouse posture, both loads on when stale', () => {
    expect(
      buildTemplateRulesConfig(
        requireTemplate('frost-protection'),
        PUMPHOUSE_TIMEZONE,
      ),
    ).toEqual({
      enabledRoles: ['heater', 'heat_tape'],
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
      timezone: PUMPHOUSE_TIMEZONE,
    });
  });

  it('gives greenhouse CO2 the burner as running, holding when stale', () => {
    expect(
      buildTemplateRulesConfig(
        requireTemplate('greenhouse-co2'),
        'America/Edmonton',
      ),
    ).toEqual({
      enabledRoles: ['co2_generator'],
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
      timezone: 'America/Edmonton',
    });
  });

  it('keeps the zone’s own timezone rather than one of its own', () => {
    const config = buildTemplateRulesConfig(
      requireTemplate('frost-protection'),
      'Europe/Oslo',
    );

    expect(config.timezone).toBe('Europe/Oslo');
  });

  it('hands out a copy, so a change to a saved config never reaches the template', () => {
    const template = requireTemplate('frost-protection');
    const config = buildTemplateRulesConfig(template, PUMPHOUSE_TIMEZONE);

    config.enabledRoles.push(DeviceRole.Lights);
    if (config.rules.heater?.kind === 'thermostat')
      config.rules.heater.onAtC = 9;

    expect(template.rulesConfig.enabledRoles).toEqual(['heater', 'heat_tape']);
    expect(template.rulesConfig.rules.heater).toMatchObject({ onAtC: 2 });
  });

  it('finds no template for a name it does not know', () => {
    expect(findRuleTemplate('make-it-warm' as RuleTemplateId)).toBeUndefined();
  });

  it('refuses a template applied with no timezone', () => {
    expect(
      parseTemplateRulesConfig(requireTemplate('frost-protection'), ''),
    ).toEqual({ ok: false, errors: ['timezone must be an IANA zone name'] });
  });
});
