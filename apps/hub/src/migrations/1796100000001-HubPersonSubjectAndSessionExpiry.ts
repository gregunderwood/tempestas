import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HubPersonSubjectAndSessionExpiry1796100000001 implements MigrationInterface {
  name = 'HubPersonSubjectAndSessionExpiry1796100000001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "people" ADD "subject" text`);
    await queryRunner.query(
      `ALTER TABLE "sessions" ADD "expires_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(`
      UPDATE "sessions" SET "expires_at" = COALESCE(
        (SELECT max("expires_at") FROM "refresh_tokens"
          WHERE "refresh_tokens"."session_id" = "sessions"."id"),
        now())`);
    await queryRunner.query(
      `ALTER TABLE "sessions" ALTER COLUMN "expires_at" SET NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sessions" DROP COLUMN "expires_at"`);
    await queryRunner.query(`ALTER TABLE "people" DROP COLUMN "subject"`);
  }
}
