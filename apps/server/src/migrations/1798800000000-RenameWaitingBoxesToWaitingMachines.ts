import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The view keeps the old name for a server from before this rename, which a rollback that could not
 * revert leaves running on this schema. Reverting gives the table its old name back, rows and all.
 */
export class RenameWaitingBoxesToWaitingMachines1798800000000 implements MigrationInterface {
  name = 'RenameWaitingBoxesToWaitingMachines1798800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "waiting_boxes" RENAME TO "waiting_machines"`,
    );
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "waiting_boxes_pkey" TO "waiting_machines_pkey"
    `);
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "uq_waiting_boxes_name" TO "uq_waiting_machines_name"
    `);
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "uq_waiting_boxes_code_hash" TO "uq_waiting_machines_code_hash"
    `);
    await queryRunner.query(`
      CREATE VIEW "waiting_boxes" AS
        SELECT "id", "name", "kind", "code_hash", "created_at", "expires_at",
               "code_used_at", "login_made_at", "is_login_unsettled", "replaces_node"
          FROM "waiting_machines"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP VIEW "waiting_boxes"`);
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "uq_waiting_machines_code_hash" TO "uq_waiting_boxes_code_hash"
    `);
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "uq_waiting_machines_name" TO "uq_waiting_boxes_name"
    `);
    await queryRunner.query(`
      ALTER TABLE "waiting_machines"
        RENAME CONSTRAINT "waiting_machines_pkey" TO "waiting_boxes_pkey"
    `);
    await queryRunner.query(
      `ALTER TABLE "waiting_machines" RENAME TO "waiting_boxes"`,
    );
  }
}
