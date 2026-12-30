import {
  ApiErrorCode,
  DeviceRole,
  findDroppedRoles,
  planDroppedDevice,
  type ApiError,
  type DroppedDevice,
  type DroppedDeviceOutcome,
  type DroppedDevicePlan,
  type HeatNotConfirmedOnDetails,
  type RuleTemplate,
} from '@tempestas/domain';
import { describeRelayState } from '../../shared/relay-state';
import type { DeviceLine } from './zone-view';
import { labelRole } from './zone-words';

// A role missing from the map has no rule row to read, so its relays are unknown, not absent.
export type RelaysByRole = ReadonlyMap<DeviceRole, readonly DeviceLine[]>;

export interface DroppedRelayLine {
  id: string;
  name: string;
  isOn: boolean;
  whatHappens: string;
}

export interface DroppedRoleView {
  role: DeviceRole;
  label: string;
  /** Null when the zones page cannot read them. */
  relays: DroppedRelayLine[] | null;
  whenUnknown: string;
}

export interface DroppedDevicesView {
  roles: DroppedRoleView[];
  roleNames: string;
  switchesBurnerOff: boolean;
  leavesHeatOn: boolean;
}

const OUTCOME_WORDS: Record<DroppedDeviceOutcome, string> = {
  'switched-off': 'switched off',
  'already-off': 'already off',
  'switched-on':
    'switched ON. It runs until somebody changes it or its agent restarts',
  'already-on':
    'still ON. It runs until somebody changes it or its agent restarts',
  'held-by-hand': 'held by hand, so it was left as it is',
  'not-confirmed-off':
    'NOT confirmed off. It may still be running, and nothing tries again',
};

export function buildDroppedDevicesView(
  rulesConfigNow: unknown,
  template: RuleTemplate,
  relaysByRole: RelaysByRole,
): DroppedDevicesView {
  const roles = findDroppedRoles(rulesConfigNow, template);
  const hasRelayTo = (plan: DroppedDevicePlan, role: DeviceRole): boolean =>
    hasRelayPlanned(role, plan, relaysByRole.get(role));
  return {
    roles: roles.map((role) => ({
      role,
      label: labelRole(role),
      relays:
        relaysByRole.get(role)?.map((relay) => toRelayLine(role, relay)) ??
        null,
      whenUnknown: describeUnknownRelays(role),
    })),
    roleNames: roles.map(labelRole).join(', '),
    switchesBurnerOff: roles.some(
      (role) =>
        role === DeviceRole.Co2Generator && hasRelayTo('switch-off', role),
    ),
    leavesHeatOn: roles.some((role) => hasRelayTo('end-on', role)),
  };
}

export function describeOutcome(dropped: DroppedDevice): string {
  const words = `${OUTCOME_WORDS[dropped.outcome]}.`;
  return dropped.reason === null ? words : `${words} ${dropped.reason}.`;
}

export function labelDroppedDevice({
  deviceName,
  role,
}: Pick<DroppedDevice, 'deviceName' | 'role'>): string {
  return `${deviceName} (${labelRole(role)})`;
}

/** Null when the server refused for any other reason, which the error snackbar already says. */
export function readHeatNotConfirmedOn(
  errorBody: unknown,
): HeatNotConfirmedOnDetails | null {
  const apiError = errorBody as Partial<ApiError> | null | undefined;
  if (apiError?.code !== ApiErrorCode.HeatNotConfirmedOn) return null;
  const details = apiError.details as
    Partial<HeatNotConfirmedOnDetails> | undefined;
  return {
    devices: details?.devices ?? [],
    switchedOn: details?.switchedOn ?? [],
  };
}

/** The server's every refusal carries a code. Without one, or when the hub lost the site, the template may be saved. */
export function isRefusal(errorBody: unknown): boolean {
  const code = (errorBody as Partial<ApiError> | null | undefined)?.code;
  return typeof code === 'string' && code !== ApiErrorCode.SiteUnreachable;
}

// Relays the page cannot read are still switched, so they are warned about as if present.
function hasRelayPlanned(
  role: DeviceRole,
  plan: DroppedDevicePlan,
  relays: readonly DeviceLine[] | undefined,
): boolean {
  if (!relays) return planDroppedDevice(role, true) === plan;
  return relays.some(
    (relay) => planDroppedDevice(role, !relay.isManual) === plan,
  );
}

function toRelayLine(role: DeviceRole, relay: DeviceLine): DroppedRelayLine {
  return {
    id: relay.id,
    name: relay.name,
    isOn: relay.isOn,
    whatHappens: describePlan(
      planDroppedDevice(role, !relay.isManual),
      relay.isOn,
    ),
  };
}

function describePlan(plan: DroppedDevicePlan, isOn: boolean): string {
  switch (plan) {
    case 'switch-off':
      return isOn ? 'will be switched off' : 'stays off';
    case 'end-on':
      return isOn ? 'stays ON' : 'will be switched ON';
    case 'leave-held':
      return `is held by hand, so it stays ${describeRelayState(isOn)}`;
  }
}

function describeUnknownRelays(role: DeviceRole): string {
  return planDroppedDevice(role, true) === 'end-on'
    ? 'relay state unknown here; its heat will be left ON'
    : 'relay state unknown here; what the rules drive will be switched off';
}
