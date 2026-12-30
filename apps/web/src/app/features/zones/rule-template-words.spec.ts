import {
  DeviceRole,
  type ZoneRuleChange,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import {
  buildTemplatePreview,
  describeRuleChange,
  describeSetpoints,
  findRolesTurnedOff,
} from './rule-template-words';
import { FROST_PROTECTION, GREENHOUSE_CO2 } from './rule-template-fixtures';

const GREENHOUSE_NOW: ZoneRulesConfig = {
  enabledRoles: [DeviceRole.Co2Generator, DeviceRole.Lights],
  sensorPolicy: { default: { source: 'mean' } },
  rules: {},
  timezone: 'America/Vancouver',
};

describe('buildTemplatePreview', () => {
  it('spells out frost protection: each load, its band and that it runs when stale', () => {
    expect(
      buildTemplatePreview(FROST_PROTECTION, undefined, 'America/Vancouver'),
    ).toEqual({
      sensorPolicy: 'Controls on the coldest probe · stale after 2 min.',
      daylight: null,
      roles: [
        {
          role: 'heater',
          label: 'Heater',
          setpoints: 'On below 2 °C, off above 5 °C.',
          whenStale: 'If its sensors go quiet: turn ON.',
        },
        {
          role: 'heat_tape',
          label: 'Heat tape',
          setpoints: 'On below 4 °C, off above 6 °C.',
          whenStale: 'If its sensors go quiet: turn ON.',
        },
      ],
      rolesTurnedOff: [],
      timezone: 'America/Vancouver',
    });
  });

  it('spells out the greenhouse burner by day and by night, holding when stale', () => {
    const preview = buildTemplatePreview(
      GREENHOUSE_CO2,
      GREENHOUSE_NOW,
      'America/Vancouver',
    );

    expect(preview.daylight).toBe(
      'Day runs 06:30 to 18:30, America/Vancouver.',
    );
    expect(preview.roles).toEqual([
      {
        role: 'co2_generator',
        label: 'CO₂ generator',
        setpoints:
          'By day, on below 1400 ppm CO₂ and off at 1500 ppm, and off at 28 °C or warmer. By night, on below 3 °C, whatever the CO₂.',
        whenStale: 'If its sensors go quiet: hold last state.',
      },
    ]);
  });

  it('names each role the zone drives now that the template would stop driving', () => {
    expect(
      buildTemplatePreview(FROST_PROTECTION, GREENHOUSE_NOW, 'UTC')
        .rolesTurnedOff,
    ).toEqual([
      { role: 'co2_generator', label: 'CO₂ generator' },
      { role: 'lights', label: 'Lights' },
    ]);
  });
});

describe('findRolesTurnedOff', () => {
  it('finds none in a zone that drives nothing yet', () => {
    expect(
      findRolesTurnedOff(
        { ...GREENHOUSE_NOW, enabledRoles: [] },
        GREENHOUSE_CO2,
      ),
    ).toEqual([]);
  });

  it('keeps a role both drive', () => {
    expect(findRolesTurnedOff(GREENHOUSE_NOW, GREENHOUSE_CO2)).toEqual([
      'lights',
    ]);
  });

  it('reads a zone whose roles are unreadable as driving nothing', () => {
    expect(
      findRolesTurnedOff(
        { enabledRoles: 'heater' } as unknown as ZoneRulesConfig,
        GREENHOUSE_CO2,
      ),
    ).toEqual([]);
  });
});

describe('describeSetpoints', () => {
  it('describes a cooling band the other way round', () => {
    expect(
      describeSetpoints({
        kind: 'thermostat',
        mode: 'cool',
        onAtC: 30,
        offAtC: 29.5,
        onStale: 'hold',
      }),
    ).toBe('On above 30 °C, off below 29.5 °C.');
  });

  it('says lights run only by day', () => {
    expect(
      describeSetpoints({
        kind: 'daylight-thermostat',
        mode: 'heat',
        onAtC: 26,
        offAtC: 27,
        onStale: 'hold',
      }),
    ).toBe('By day, on below 26 °C, off above 27 °C. Off by night.');
  });
});

describe('describeRuleChange', () => {
  it('names the template and where it was applied from', () => {
    expect(
      describeRuleChange({
        templateName: 'Greenhouse CO₂',
        changedFrom: '192.168.10.20',
      } as ZoneRuleChange),
    ).toBe('Greenhouse CO₂ applied from 192.168.10.20');
  });
});
