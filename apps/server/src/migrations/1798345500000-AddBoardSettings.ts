import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What a person chose for a board's buses, what the board last reported, and each reboot ordered.
 * Every column is empty until a node on contract 1.8 says hello or a person sets it. Reverting
 * drops them, and changes nothing on a node: its boot file keeps what was last written.
 */
export class AddBoardSettings1798345500000 implements MigrationInterface {
  name = 'AddBoardSettings1798345500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "nodes"
        ADD "board_settings" jsonb,
        ADD "board" jsonb
    `);
    await queryRunner.query(`
      ALTER TABLE "node_configurations" ADD "board_settings" jsonb
    `);
    await queryRunner.query(`
      CREATE TABLE "node_reboots" (
        "id"                  uuid        PRIMARY KEY,
        "node_id"             uuid        NOT NULL,
        "ordered_at"          timestamptz NOT NULL,
        "host_boot_id_before" text,
        CONSTRAINT "fk_node_reboots_node" FOREIGN KEY ("node_id")
          REFERENCES "nodes" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "ix_node_reboots_node_ordered"
        ON "node_reboots" ("node_id", "ordered_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "node_reboots"`);
    await queryRunner.query(`
      ALTER TABLE "node_configurations" DROP COLUMN "board_settings"
    `);
    await queryRunner.query(`
      ALTER TABLE "nodes"
        DROP COLUMN "board",
        DROP COLUMN "board_settings"
    `);
  }
}
