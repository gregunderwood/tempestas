import type {
  DeviceRole,
  RoleRule,
  RuleTemplate,
  ZoneRuleChange,
  ZoneRulesConfig,
} from '@tempestas/domain';
import {
  describeSensorPolicy,
  describeStalePolicy,
  labelRole,
} from './zone-words';

export interface TemplateRoleLine {
  role: DeviceRole;
  label: string;
  setpoints: string;
  whenStale: string;
}

export interface RoleTurnedOff {
  role: DeviceRole;
  label: string;
}

export interface TemplatePreview {
  sensorPolicy: string;
  daylight: string | null;
  roles: TemplateRoleLine[];
  rolesTurnedOff: RoleTurnedOff[];
  timezone: string;
}

export function buildTemplatePreview(
  template: RuleTemplate,
  zoneRulesConfig: Partial<ZoneRulesConfig> | undefined,
  zoneTimezone: string,
): TemplatePreview {
  const { rulesConfig } = template;
  return {
    sensorPolicy: `${describeSensorPolicy(rulesConfig.sensorPolicy.default)}.`,
    daylight: rulesConfig.daylight
      ? `Day runs ${rulesConfig.daylight.start} to ${rulesConfig.daylight.end}, ${zoneTimezone}.`
      : null,
    roles: rulesConfig.enabledRoles.flatMap((role) =>
      describeTemplateRole(role, rulesConfig.rules[role]),
    ),
    rolesTurnedOff: findRolesTurnedOff(zoneRulesConfig, template).map(
      (role) => ({ role, label: labelRole(role) }),
    ),
    timezone: zoneTimezone,
  };
}

// Owned today and not by the template: their relays are left as they are, and no rule drives them.
export function findRolesTurnedOff(
  zoneRulesConfig: Partial<ZoneRulesConfig> | undefined,
  template: RuleTemplate,
): DeviceRole[] {
  const ownedNow = Array.isArray(zoneRulesConfig?.enabledRoles)
    ? zoneRulesConfig.enabledRoles
    : [];
  return ownedNow.filter(
    (role) => !template.rulesConfig.enabledRoles.includes(role),
  );
}

export function describeSetpoints(rule: RoleRule): string {
  switch (rule.kind) {
    case 'thermostat':
      return describeThermostatBand(rule.mode, rule.onAtC, rule.offAtC, 'On');
    case 'daylight-thermostat':
      return `By day, ${describeThermostatBand(rule.mode, rule.onAtC, rule.offAtC, 'on')} Off by night.`;
    case 'co2-burner':
      return (
        `By day, on below ${rule.co2OnPpm} ppm CO₂ and off at ${rule.co2OffPpm} ppm, ` +
        `and off at ${rule.dayOffAtC} °C or warmer. ` +
        `By night, on below ${rule.nightOnBelowC} °C, whatever the CO₂.`
      );
  }
}

export function describeRuleChange(change: ZoneRuleChange): string {
  return `${change.templateName} applied from ${change.changedFrom}`;
}

function describeTemplateRole(
  role: DeviceRole,
  rule: RoleRule | undefined,
): TemplateRoleLine[] {
  if (!rule) return [];
  return [
    {
      role,
      label: labelRole(role),
      setpoints: describeSetpoints(rule),
      whenStale: describeStalePolicy(rule.onStale),
    },
  ];
}

function describeThermostatBand(
  mode: 'heat' | 'cool',
  onAtC: number,
  offAtC: number,
  onWord: 'On' | 'on',
): string {
  return mode === 'heat'
    ? `${onWord} below ${onAtC} °C, off above ${offAtC} °C.`
    : `${onWord} above ${onAtC} °C, off below ${offAtC} °C.`;
}
