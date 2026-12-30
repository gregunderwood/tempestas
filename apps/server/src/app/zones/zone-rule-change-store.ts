import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import type {
  RuleTemplateId,
  Zone,
  ZoneRuleChange,
  ZoneRulesConfig,
} from '@tempestas/domain';
import { findRuleTemplate } from '../rules/rule-templates';

export interface RulesConfigReplacement {
  zoneId: string;
  template: RuleTemplateId;
  changedFrom: string;
  changedAt: Date;
  /** Given the config as stored; throwing leaves the zone and the log as they were. */
  buildRulesConfig(rulesConfigBefore: unknown): ZoneRulesConfig;
}

export interface ReplacedRulesConfig {
  zone: Zone;
  change: ZoneRuleChange;
}

interface LockedZoneRow {
  rulesConfig: unknown;
}

interface ZoneRow {
  id: string;
  slug: string;
  displayName: string;
  rulesConfig: ZoneRulesConfig;
  updatedAt: Date;
}

interface ChangeRow extends Omit<ZoneRuleChange, 'changedAt' | 'templateName'> {
  changedAt: Date;
}

const ZONE_COLUMNS = `
  id,
  slug,
  display_name AS "displayName",
  rules_config AS "rulesConfig",
  updated_at AS "updatedAt"`;

const CHANGE_COLUMNS = `
  id,
  zone_id AS "zoneId",
  template,
  rules_config_before AS "rulesConfigBefore",
  rules_config_after AS "rulesConfigAfter",
  changed_from AS "changedFrom",
  changed_at AS "changedAt"`;

@Injectable()
export class ZoneRuleChangeStore {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  // One transaction with the zone row locked, so two applies cannot log the same "before".
  async replaceRulesConfig(
    replacement: RulesConfigReplacement,
  ): Promise<ReplacedRulesConfig | null> {
    return this.source.transaction(async (manager) => {
      const locked = await lockZone(manager, replacement.zoneId);
      if (locked === null) return null;
      const rulesConfigAfter = replacement.buildRulesConfig(locked.rulesConfig);
      const zone = await saveRulesConfig(
        manager,
        replacement.zoneId,
        rulesConfigAfter,
      );
      const change = await logChange(manager, {
        ...replacement,
        rulesConfigBefore: locked.rulesConfig,
        rulesConfigAfter,
      });
      return { zone, change };
    });
  }

  async findChanges(zoneId: string): Promise<ZoneRuleChange[]> {
    const rows: ChangeRow[] = await this.source.query(
      `SELECT ${CHANGE_COLUMNS} FROM zone_rule_changes
        WHERE zone_id = $1
        ORDER BY changed_at DESC, id`,
      [zoneId],
    );
    return rows.map(toZoneRuleChange);
  }
}

async function lockZone(
  manager: EntityManager,
  zoneId: string,
): Promise<LockedZoneRow | null> {
  const rows: LockedZoneRow[] = await manager.query(
    `SELECT rules_config AS "rulesConfig" FROM zones WHERE id = $1 FOR UPDATE`,
    [zoneId],
  );
  return rows[0] ?? null;
}

// Stringified, since node-postgres sends a JS array as a Postgres array rather than JSON.
async function saveRulesConfig(
  manager: EntityManager,
  zoneId: string,
  rulesConfig: ZoneRulesConfig,
): Promise<Zone> {
  const [rows]: [ZoneRow[], number] = await manager.query(
    `UPDATE zones SET rules_config = $2, updated_at = now()
      WHERE id = $1
      RETURNING ${ZONE_COLUMNS}`,
    [zoneId, JSON.stringify(rulesConfig)],
  );
  const [row] = rows;
  return { ...row, updatedAt: row.updatedAt.toISOString() };
}

type ChangeToLog = Omit<RulesConfigReplacement, 'buildRulesConfig'> & {
  rulesConfigBefore: unknown;
  rulesConfigAfter: ZoneRulesConfig;
};

async function logChange(
  manager: EntityManager,
  change: ChangeToLog,
): Promise<ZoneRuleChange> {
  const rows: ChangeRow[] = await manager.query(
    `INSERT INTO zone_rule_changes (zone_id, template, rules_config_before, rules_config_after, changed_from, changed_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${CHANGE_COLUMNS}`,
    [
      change.zoneId,
      change.template,
      JSON.stringify(change.rulesConfigBefore),
      JSON.stringify(change.rulesConfigAfter),
      change.changedFrom,
      change.changedAt,
    ],
  );
  return toZoneRuleChange(rows[0]);
}

function toZoneRuleChange(row: ChangeRow): ZoneRuleChange {
  return {
    ...row,
    templateName: findRuleTemplate(row.template)?.displayName ?? row.template,
    changedAt: row.changedAt.toISOString(),
  };
}
