// Pure: the outage night as the rules would have recorded it, so the node health report lists a stale period.
import { findHistoryStart } from './history-window.mjs';
import { chooseOutageNode, findOutage } from './simulated-outage.mjs';

/**
 * One period per role the outage node's zone owns, or none when another node's probes kept that
 * zone's readings fresh, or the outage night overlaps the first real reading.
 * @returns {{ zoneId: string, from: Date, until: Date, periods: object[] } | null}
 */
export function buildOutageStalePeriods({ probes, zones, now }) {
  const outageNodeId = chooseOutageNode(probes.map((probe) => probe.nodeId));
  const outageProbes = probes.filter((probe) => probe.nodeId === outageNodeId);
  const zoneId = outageProbes[0]?.zoneId ?? null;
  const zone = zones.find((candidate) => candidate.zoneId === zoneId);
  if (!zone) return null;
  const isZoneReadByAnotherNode = probes.some(
    (probe) => probe.zoneId === zoneId && probe.nodeId !== outageNodeId,
  );
  if (isZoneReadByAnotherNode) return null;

  const timezone = outageProbes[0].timezone;
  const outage = findOutage(now, timezone);
  const firstRealReadingAt = findEarliestFirstRealReading(outageProbes);
  if (outage.until >= firstRealReadingAt) return null;

  return {
    zoneId,
    from: findHistoryStart(now, timezone),
    until: firstRealReadingAt,
    periods: listOwnedRules(zone.rulesConfig).map(({ role, rule }) => ({
      zoneId,
      role,
      policy: rule.onStale,
      startedAt: new Date(
        outage.from.getTime() + readMaxAgeMs(zone.rulesConfig, rule),
      ),
      endedAt: outage.until,
    })),
  };
}

function findEarliestFirstRealReading(probes) {
  return new Date(
    Math.min(...probes.map((probe) => probe.firstRealReading.at.getTime())),
  );
}

function listOwnedRules(rulesConfig) {
  return (rulesConfig?.enabledRoles ?? []).flatMap((role) => {
    const rule = rulesConfig.rules?.[role];
    return rule ? [{ role, rule }] : [];
  });
}

// With no maximum age a quiet sensor is stale at once, as the rules see it.
function readMaxAgeMs(rulesConfig, rule) {
  return (
    rule.sensor?.maxAgeMs ?? rulesConfig.sensorPolicy?.default?.maxAgeMs ?? 0
  );
}
