import { vi } from 'vitest';
import type { Repository } from 'typeorm';
import {
  DeviceRole,
  NodeStatus,
  type GpioLevel,
  type RuleTemplate,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { DivergenceLog } from '../common/divergence-log';
import { DevicesService } from '../devices/devices.service';
import type { DeviceEntity } from '../devices/models';
import type {
  HardwareService,
  PinCommand,
  PinStateReport,
} from '../hardware/hardware.service';
import type { NodeEntity } from '../nodes/models';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import { findRuleTemplate } from '../rules/rule-templates';
import { DroppedDevices } from './dropped-devices';

export const BENCH_NOW = new Date('2026-12-27T20:15:00Z');
export const AN_HOUR_AGO = new Date('2026-12-27T19:15:00Z');
export const A_MINUTE_AGO = new Date('2026-12-27T20:14:00Z');
export const MINIMUM_OFF_ENDS = '2026-12-27T20:19:00.000Z';
const TWO_HOURS_AGO = new Date('2026-12-27T18:15:00Z');
const MINIMUM_OFF_SECONDS = 300;
export const ON_LEVEL = 0;
export const OFF_LEVEL = 1;

export const FROST_PROTECTION = requireTemplate('frost-protection');
export const GREENHOUSE_CO2 = requireTemplate('greenhouse-co2');

function requireTemplate(
  templateId: 'frost-protection' | 'greenhouse-co2',
): RuleTemplate {
  const template = findRuleTemplate(templateId);
  if (!template) throw new Error(`no ${templateId} template`);
  return template;
}

export const RUNNING = { onAt: AN_HOUR_AGO, offAt: null };
export const RESTING = { onAt: TWO_HOURS_AGO, offAt: AN_HOUR_AGO };
export const WITHIN_MINIMUM_OFF_TIME = {
  onAt: TWO_HOURS_AGO,
  offAt: A_MINUTE_AGO,
};

export function buildNode(overrides: Partial<NodeEntity> = {}): NodeEntity {
  return {
    id: 'node-id',
    slug: 'sim-pi',
    status: NodeStatus.Admitted,
    online: true,
    ...overrides,
  } as NodeEntity;
}

export function buildDevice(
  overrides: Partial<DeviceEntity> & { id: string },
): DeviceEntity {
  return {
    name: overrides.id,
    zoneId: 'zone-id',
    nodeId: 'node-id',
    node: buildNode(),
    gpio: 5,
    onLevel: ON_LEVEL,
    onDelayDuration: MINIMUM_OFF_SECONDS,
    onAt: null,
    offAt: null,
    rulesEnabled: true,
    ...overrides,
  } as DeviceEntity;
}

export interface BenchOptions {
  /** Pins whose node last said something other than what the row says; null is unknown. */
  reportedLevels?: Map<number, GpioLevel | null>;
  failuresByPin?: Map<number, Error>;
  onCommand?: (command: PinCommand) => void;
}

// The real DevicesService, so every interlock these cases rely on is the one that ships.
export function buildDroppedDevicesBench(
  devices: DeviceEntity[],
  options: BenchOptions = {},
) {
  const reportedLevels = new Map<number, GpioLevel | null>([
    ...devices.map(
      (device) => [device.gpio, device.offAt ? OFF_LEVEL : ON_LEVEL] as const,
    ),
    ...(options.reportedLevels ?? []),
  ]);
  const setPin = vi.fn(async (_nodeId: string, command: PinCommand) => {
    const failure = options.failuresByPin?.get(command.pin);
    if (failure) throw failure;
    options.onCommand?.(command);
    reportedLevels.set(command.pin, command.level);
  });
  const hardware = {
    setPin,
    lastPinReport: (nodeId: string, pin: number): PinStateReport | null => {
      const level = reportedLevels.get(pin) ?? null;
      return {
        nodeId,
        pin,
        level,
        known: level !== null,
        observedAt: BENCH_NOW,
        live: true,
      };
    },
  } as unknown as HardwareService;
  const devicesService = new DevicesService(
    {
      find: async ({ where }: { where: { role: { value: DeviceRole[] } } }) =>
        devices.filter(
          (device) =>
            device.role !== null && where.role.value.includes(device.role),
        ),
      findOne: async ({ where }: { where: { id: string } }) =>
        devices.find((device) => device.id === where.id) ?? null,
      save: async (device: DeviceEntity) => device,
    } as unknown as Repository<DeviceEntity>,
    {} as Repository<NodeEntity>,
    hardware,
    new FixedClock(BENCH_NOW),
    { publishDeviceState: vi.fn() } as unknown as RealtimeGateway,
    new DivergenceLog(),
  );
  return { droppedDevices: new DroppedDevices(devicesService), setPin };
}
