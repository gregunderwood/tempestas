import type { StackApi } from '../support/stack';

interface DeviceSummary {
  id: string;
  name: string;
}

export async function removeDevicesNamedFrom(
  stackApi: StackApi,
  prefix: string,
): Promise<void> {
  const devices = await stackApi.get<DeviceSummary[]>('/api/devices');
  const testDevices = devices.filter((device) =>
    device.name.startsWith(prefix),
  );
  for (const device of testDevices) {
    await stackApi.postIgnoringStatus(`/api/devices/${device.id}/off`);
    await stackApi.delete(`/api/devices/${device.id}`);
  }
}

interface ZoneRoles {
  id: string;
  rulesConfig?: { enabledRoles?: string[] } | null;
}

interface NodePins {
  slug: string;
  zoneId: string | null;
  capabilities?: { gpio?: { pins?: number[] } };
}

interface PlannedDevice {
  nodeSlug: string;
  pin: number;
  zoneId: string | null;
  role: string | null;
}

// As tools/lib/fake-stack.sh wires them: each zone's roles on its node's pins, then spare pins take the roles left over.
export async function addDeviceOnEveryRelayPin(
  stackApi: StackApi,
  prefix: string,
): Promise<void> {
  const zones = await stackApi.get<ZoneRoles[]>('/api/zones');
  const nodes = await stackApi.get<NodePins[]>('/api/nodes');
  for (const device of planDevicesOnPins(zones, nodes)) {
    await stackApi.post('/api/devices', {
      nodeId: device.nodeSlug,
      zoneId: device.zoneId ?? undefined,
      name: nameDeviceOnPin(prefix, device),
      gpio: device.pin,
      onLevel: 1,
      onDelayDuration: 0,
      rulesEnabled: true,
      role: device.role,
    });
  }
}

function nameDeviceOnPin(prefix: string, device: PlannedDevice): string {
  const label = device.role?.split('_').join(' ') ?? `pin ${device.pin}`;
  return `${prefix} ${label}`;
}

function planDevicesOnPins(
  zones: readonly ZoneRoles[],
  nodes: readonly NodePins[],
): PlannedDevice[] {
  const rolesByZone = new Map(
    zones.map((zone) => [zone.id, zone.rulesConfig?.enabledRoles ?? []]),
  );
  const wired: PlannedDevice[] = [];
  const sparePins: PlannedDevice[] = [];
  for (const node of nodes) {
    const roles = rolesByZone.get(node.zoneId ?? '') ?? [];
    const pins = node.capabilities?.gpio?.pins ?? [];
    pins.forEach((pin, position) => {
      const device = {
        nodeSlug: node.slug,
        pin,
        zoneId: node.zoneId,
        role: roles[position] ?? null,
      };
      if (device.role === null) sparePins.push(device);
      else wired.push(device);
    });
  }
  const isWired = (zoneId: string, role: string): boolean =>
    wired.some((device) => device.zoneId === zoneId && device.role === role);
  const unwiredRoles = zones.flatMap((zone) =>
    (rolesByZone.get(zone.id) ?? [])
      .filter((role) => !isWired(zone.id, role))
      .map((role) => ({ zoneId: zone.id, role })),
  );
  const sparePinsWithLeftoverRoles = sparePins.map((sparePin, position) => ({
    ...sparePin,
    ...unwiredRoles[position],
  }));
  return [...wired, ...sparePinsWithLeftoverRoles];
}
