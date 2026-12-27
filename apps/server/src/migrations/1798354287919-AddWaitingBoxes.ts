import { MigrationInterface, QueryRunner } from 'typeorm';

/** Reverting forgets the waiting boxes, so one that already has its login then arrives pending. */
export class AddWaitingBoxes1798354287919 implements MigrationInterface {
  name = 'AddWaitingBoxes1798354287919';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "waiting_boxes" (
        "id"                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        "name"               text        NOT NULL,
        "kind"               text        NOT NULL,
        "code_hash"          text,
        "created_at"         timestamptz NOT NULL,
        "expires_at"         timestamptz NOT NULL,
        "code_used_at"       timestamptz,
        "login_made_at"      timestamptz,
        "is_login_unsettled" boolean     NOT NULL DEFAULT false,
        CONSTRAINT "uq_waiting_boxes_name" UNIQUE ("name"),
        CONSTRAINT "uq_waiting_boxes_code_hash" UNIQUE ("code_hash")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "waiting_boxes"`);
  }
}
