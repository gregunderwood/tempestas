import { findFreePinOnSimulatedPi, SIMULATED_PI } from './simulated-pi';
import type { StackApi } from './stack';

export interface ZoneSummary {
  id: string;
  slug: string;
  rulesConfig: { enabledRoles: string[] };
}

interface RelayOnSimulatedPi {
  name: string;
  zoneSlug: string;
  role: string;
}

export async function findZoneOnStack(
  stackApi: StackApi,
  zoneSlug: string,
): Promise<ZoneSummary> {
  const zones = await stackApi.get<ZoneSummary[]>('/api/zones');
  const zone = zones.find((candidate) => candidate.slug === zoneSlug);
  if (!zone) throw new Error(`the stack has no ${zoneSlug} zone`);
  return zone;
}

export async function applyTemplateOnStack(
  stackApi: StackApi,
  zoneSlug: string,
  template: string,
): Promise<void> {
  const zone = await findZoneOnStack(stackApi, zoneSlug);
  await stackApi.post(`/api/zones/${zone.id}/template`, { template });
}

// A walkthrough puts a zone back by applying the template it started on, so it must start on that one.
export async function requireZoneDrives(
  stackApi: StackApi,
  zoneSlug: string,
  roles: readonly string[],
): Promise<void> {
  const zone = await findZoneOnStack(stackApi, zoneSlug);
  const ownedRoles = [...zone.rulesConfig.enabledRoles].sort().join(', ');
  if (ownedRoles === [...roles].sort().join(', ')) return;
  throw new Error(
    `the walkthrough starts on a ${zoneSlug} that drives ${roles.join(', ')}, not "${ownedRoles}"`,
  );
}

/** The id of a relay the zone's rules drive, which the stack leaves unwired. */
export async function addRelayOnSimulatedPi(
  stackApi: StackApi,
  relay: RelayOnSimulatedPi,
): Promise<string> {
  const zone = await findZoneOnStack(stackApi, relay.zoneSlug);
  const response = await stackApi.post('/api/devices', {
    nodeId: SIMULATED_PI,
    zoneId: zone.id,
    name: relay.name,
    gpio: await findFreePinOnSimulatedPi(stackApi),
    onLevel: 1,
    onDelayDuration: 0,
    rulesEnabled: true,
    role: relay.role,
  });
  return ((await response.json()) as { id: string }).id;
}
