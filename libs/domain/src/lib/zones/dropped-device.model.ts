import { DeviceRole } from '../devices/device.model';
import type { RuleTemplate } from './rule-template.model';
import type { ZoneRulesConfig } from './zone.model';

/** What applying a template does with a device in a role it stops driving. */
export type DroppedDevicePlan = 'switch-off' | 'end-on' | 'leave-held';

export type DroppedDeviceOutcome =
  | 'switched-off'
  | 'already-off'
  | 'switched-on'
  | 'already-on'
  /** A person had taken it off the rules, so it is left as they put it. */
  | 'held-by-hand'
  /** Not known to be off: the command failed, or its node has not reported it off. */
  | 'not-confirmed-off';

export interface DroppedDevice {
  deviceId: string;
  deviceName: string;
  role: DeviceRole;
  outcome: DroppedDeviceOutcome;
  /** Why it is not confirmed; null for every other outcome. */
  reason: string | null;
}

export interface HeatNotConfirmedOn {
  deviceId: string;
  deviceName: string;
  role: DeviceRole;
  reason: string;
  /** When its minimum off time ends; null when something else keeps it from being confirmed. */
  canTurnOnAt: string | null;
}

/** The `details` of a `HEAT_NOT_CONFIRMED_ON` refusal. */
export interface HeatNotConfirmedOnDetails {
  devices: HeatNotConfirmedOn[];
  /** Names of heat this attempt did switch on before another failed; the zone's rules drive it again. */
  switchedOn: string[];
}

// Left off with no rule, either of these lets pipes freeze.
const HEAT_ROLES: readonly DeviceRole[] = [
  DeviceRole.Heater,
  DeviceRole.HeatTape,
];

const DEVICE_ROLES: readonly DeviceRole[] = Object.values(DeviceRole);

/** Owned by the zone's rules now and not by the template. Takes the config as stored, which may be unreadable. */
export function findDroppedRoles(
  rulesConfigNow: unknown,
  template: RuleTemplate,
): DeviceRole[] {
  const ownedNow = (rulesConfigNow as Partial<ZoneRulesConfig> | null)
    ?.enabledRoles;
  if (!Array.isArray(ownedNow)) return [];
  return ownedNow.filter(
    (role) =>
      DEVICE_ROLES.includes(role) &&
      !template.rulesConfig.enabledRoles.includes(role),
  );
}

export function planDroppedDevice(
  role: DeviceRole,
  isDrivenByRules: boolean,
): DroppedDevicePlan {
  if (!isDrivenByRules) return 'leave-held';
  return HEAT_ROLES.includes(role) ? 'end-on' : 'switch-off';
}
