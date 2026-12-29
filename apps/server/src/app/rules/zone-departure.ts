import type { DeviceRole, ZoneRulesConfig } from '@tempestas/domain';
import {
  resolveSensorPolicy,
  selectSource,
  type NodeSample,
} from './climate-resolver';

export interface ZoneDeparture {
  config: ZoneRulesConfig;
  /** The zone's newest sample per sensor, as the engine reads them before the move. */
  samples: readonly NodeSample[];
  movingNodeSlug: string;
  /** Roles with a relay in the zone that rules switch. */
  drivenRoles: readonly DeviceRole[];
}

// A role the moving node is the last candidate for goes from read to no-sensor, which runs it on its onStale and raises the banner.
export function findRolesLeftWithNoSensor(
  departure: ZoneDeparture,
): DeviceRole[] {
  const { config, samples, movingNodeSlug, drivenRoles } = departure;
  const samplesLeftBehind = samples.filter(
    (sample) => sample.nodeId !== movingNodeSlug,
  );
  return config.enabledRoles
    .filter((role) => drivenRoles.includes(role))
    .filter((role) => {
      const source = resolveSensorPolicy(config, role).source;
      const hasCandidateNow = selectSource(samples, source).length > 0;
      const hasCandidateAfter =
        selectSource(samplesLeftBehind, source).length > 0;
      return hasCandidateNow && !hasCandidateAfter;
    });
}
