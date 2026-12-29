import type { SensorPolicy, ZoneRulesConfig } from '@tempestas/domain';

const TWO_MINUTES_MILLISECONDS = 120_000;

export const NEW_ZONE_SENSOR_POLICY: SensorPolicy = {
  source: 'mean',
  maxAgeMs: TWO_MINUTES_MILLISECONDS,
};

// No owned role and no rule, so the zone drives nothing until its rules are turned on.
export function buildRulesOffConfig(timezone: string): ZoneRulesConfig {
  return {
    enabledRoles: [],
    sensorPolicy: { default: { ...NEW_ZONE_SENSOR_POLICY } },
    rules: {},
    timezone,
  };
}
