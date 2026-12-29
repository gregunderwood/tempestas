import { parseZoneRulesConfig } from '../rules/rules-config';
import { buildRulesOffConfig, NEW_ZONE_SENSOR_POLICY } from './new-zone-config';

describe('buildRulesOffConfig', () => {
  it('owns no role and has no rule, so the zone drives nothing', () => {
    const config = buildRulesOffConfig('America/Vancouver');

    expect(config.enabledRoles).toEqual([]);
    expect(config.rules).toEqual({});
    expect(config.daylight).toBeUndefined();
  });

  it('reads every probe, fresh within two minutes, as existing zones do', () => {
    expect(buildRulesOffConfig('America/Vancouver').sensorPolicy).toEqual({
      default: { source: 'mean', maxAgeMs: 120_000 },
    });
  });

  it('keeps the chosen timezone', () => {
    expect(buildRulesOffConfig('Europe/Amsterdam').timezone).toBe(
      'Europe/Amsterdam',
    );
  });

  it('passes the check the rules engine applies', () => {
    expect(
      parseZoneRulesConfig(buildRulesOffConfig('America/Vancouver')),
    ).toEqual({
      ok: true,
      config: buildRulesOffConfig('America/Vancouver'),
    });
  });

  it('gives each zone its own sensor policy, so editing one cannot change another', () => {
    const config = buildRulesOffConfig('America/Vancouver');

    expect(config.sensorPolicy.default).not.toBe(NEW_ZONE_SENSOR_POLICY);
  });
});
