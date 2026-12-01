import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNodeConfigurations1796083200000 implements MigrationInterface {
  name = 'AddNodeConfigurations1796083200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "devices" ADD "on_when_cut_off" boolean`,
    );
    await queryRunner.query(`
      ALTER TABLE "nodes"
        ADD "sensor_settings"  jsonb,
        ADD "takes_config"     boolean NOT NULL DEFAULT false,
        ADD "config_revision"  integer,
        ADD "config_id"        text,
        ADD "settings_problem" text
    `);
    await queryRunner.query(`
      CREATE TABLE "node_configurations" (
        "id"           uuid        PRIMARY KEY,
        "node_id"      uuid        NOT NULL,
        "revision"     integer     NOT NULL,
        "sensor"       jsonb       NOT NULL,
        "lines"        jsonb       NOT NULL,
        "outcome"      text        NOT NULL,
        "reason"       text,
        "refused_pins" jsonb       NOT NULL,
        "sent_at"      timestamptz NOT NULL,
        "answered_at"  timestamptz,
        CONSTRAINT "fk_node_configurations_node" FOREIGN KEY ("node_id")
          REFERENCES "nodes" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "uq_node_configurations_node_revision"
        ON "node_configurations" ("node_id", "revision")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "node_configurations"`);
    await queryRunner.query(`
      ALTER TABLE "nodes"
        DROP COLUMN "settings_problem",
        DROP COLUMN "config_id",
        DROP COLUMN "config_revision",
        DROP COLUMN "takes_config",
        DROP COLUMN "sensor_settings"
    `);
    await queryRunner.query(
      `ALTER TABLE "devices" DROP COLUMN "on_when_cut_off"`,
    );
  }
}
