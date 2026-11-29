import { DeviceRole, type SensorSource } from '@tempestas/domain';
import { parseZoneRulesConfig } from '../rules/rules-config';
import {
  findSensorSourceByRole,
  findSensorSourceFor,
} from './heating-setpoints';

/** Where the zone's CO2 rule is set to hold it by day, and which probes it reads. */
export interface Co2Target {
  targetPpm: number | null;
  sensorSource: SensorSource;
}

// The on-setpoint, because below it the burner should already be enriching.
export function findCo2Target(rulesConfig: unknown): Co2Target {
  return {
    targetPpm: findCo2OnPpm(rulesConfig),
    sensorSource: findSensorSourceFor(
      DeviceRole.Co2Generator,
      findSensorSourceByRole(rulesConfig, [DeviceRole.Co2Generator]),
    ),
  };
}

function findCo2OnPpm(rulesConfig: unknown): number | null {
  const parsed = parseZoneRulesConfig(rulesConfig);
  if (parsed.ok === false) return null;
  const rule = parsed.config.rules[DeviceRole.Co2Generator];
  return rule?.kind === 'co2-burner' ? rule.co2OnPpm : null;
}
