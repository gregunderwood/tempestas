import type { DroppedDevice } from './dropped-device.model';
import type { Zone, ZoneRulesConfig } from './zone.model';

export const RULE_TEMPLATE_IDS = [
  'frost-protection',
  'greenhouse-co2',
] as const;

export type RuleTemplateId = (typeof RULE_TEMPLATE_IDS)[number];

/** A zone's rules as reviewed in code; applying one keeps only the zone's own timezone. */
export type TemplateRulesConfig = Omit<ZoneRulesConfig, 'timezone'>;

export interface RuleTemplate {
  id: RuleTemplateId;
  displayName: string;
  summary: string;
  rulesConfig: TemplateRulesConfig;
}

export interface ApplyRuleTemplatePayload {
  template: RuleTemplateId;
}

/** One template applied to one zone, kept with what it replaced. */
export interface ZoneRuleChange {
  id: string;
  zoneId: string;
  template: RuleTemplateId;
  /** The template's name as this server knows it, read from the code rather than stored. */
  templateName: string;
  /** As it was stored, which may be a config the rules engine refused. */
  rulesConfigBefore: unknown;
  rulesConfigAfter: ZoneRulesConfig;
  /** The address the request came from: the machine has no sign-in to name a person by. */
  changedFrom: string;
  changedAt: string;
}

export interface AppliedRuleTemplate {
  zone: Zone;
  change: ZoneRuleChange;
  /** Every device in a role the template stopped driving, and what happened to it. */
  droppedDevices: DroppedDevice[];
}

export function isRuleTemplateId(
  candidate: unknown,
): candidate is RuleTemplateId {
  return RULE_TEMPLATE_IDS.some((templateId) => templateId === candidate);
}
