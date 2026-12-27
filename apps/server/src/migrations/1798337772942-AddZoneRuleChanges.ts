import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A zone's rules change only by applying a reviewed template, and each change is kept with the
 * config it replaced and the address it came from. Reverting drops the log; the zones keep the
 * rules last applied.
 */
export class AddZoneRuleChanges1798337772942 implements MigrationInterface {
  name = 'AddZoneRuleChanges1798337772942';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "zone_rule_changes" (
        "id"                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        "zone_id"             uuid        NOT NULL,
        "template"            text        NOT NULL,
        "rules_config_before" jsonb       NOT NULL,
        "rules_config_after"  jsonb       NOT NULL,
        "changed_from"        text        NOT NULL,
        "changed_at"          timestamptz NOT NULL,
        CONSTRAINT "fk_zone_rule_changes_zone" FOREIGN KEY ("zone_id")
          REFERENCES "zones" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "ix_zone_rule_changes_zone_changed_at"
        ON "zone_rule_changes" ("zone_id", "changed_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "zone_rule_changes"`);
  }
}
