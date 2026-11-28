import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Record each stretch the rules ran a role on its `onStale` policy, so the node
 * health report can list a night the heater ran blind on its last state.
 *
 * A row is written when a role goes stale and closed when fresh readings come
 * back, never once per evaluation, so a long outage stays one row. The partial
 * unique index holds the invariant the writer relies on: one open period per
 * zone and role.
 */
export class AddStaleSensorPeriods1795905221325 implements MigrationInterface {
  name = 'AddStaleSensorPeriods1795905221325';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "stale_sensor_periods" (
        "id"         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        "zone_id"    uuid        NOT NULL,
        "role"       text        NOT NULL,
        "policy"     text        NOT NULL,
        "started_at" timestamptz NOT NULL,
        "ended_at"   timestamptz,
        CONSTRAINT "fk_stale_sensor_periods_zone" FOREIGN KEY ("zone_id")
          REFERENCES "zones" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "ix_stale_sensor_periods_zone_started"
        ON "stale_sensor_periods" ("zone_id", "started_at")
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "ux_stale_sensor_periods_one_open"
        ON "stale_sensor_periods" ("zone_id", "role")
        WHERE "ended_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "stale_sensor_periods"`);
  }
}
