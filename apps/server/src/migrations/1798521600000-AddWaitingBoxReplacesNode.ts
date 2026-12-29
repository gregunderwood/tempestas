import { MigrationInterface, QueryRunner } from 'typeorm';

/** Reverting takes a box waiting to replace a node as joined, so its new login is kept. */
export class AddWaitingBoxReplacesNode1798521600000 implements MigrationInterface {
  name = 'AddWaitingBoxReplacesNode1798521600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "waiting_boxes" ADD "replaces_node" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "waiting_boxes" DROP COLUMN "replaces_node"`,
    );
  }
}
