import type { Device } from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../../shared/time';

export function isHeldOffByInterlock(device: Device): boolean {
  return !device.isOn && !device.canTurnOn && Boolean(device.canTurnOnAt);
}

export function secondsUntilRestart(
  device: Device,
  now: number,
): number | null {
  if (device.isOn || !device.canTurnOnAt) return null;
  const restartAt = Date.parse(device.canTurnOnAt);
  return restartAt > now
    ? Math.ceil((restartAt - now) / MILLISECONDS_PER_SECOND)
    : null;
}
