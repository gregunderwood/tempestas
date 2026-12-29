import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HubIdentity1796100000000 implements MigrationInterface {
  name = 'HubIdentity1796100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "people" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "email" text NOT NULL,
        "display_name" text,
        "is_owner" boolean NOT NULL DEFAULT false,
        "invited_by_person_id" uuid,
        "invited_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "first_signed_in_at" TIMESTAMP WITH TIME ZONE,
        "last_signed_in_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_people" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_people_email" UNIQUE ("email"),
        CONSTRAINT "CHK_people_email_is_lower_case" CHECK ("email" = lower("email")),
        CONSTRAINT "FK_people_invited_by" FOREIGN KEY ("invited_by_person_id")
          REFERENCES "people"("id") ON DELETE SET NULL
      )`);
    await queryRunner.query(`
      CREATE TABLE "sign_in_attempts" (
        "state_hash" text NOT NULL,
        "nonce" text NOT NULL,
        "code_verifier" text NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        CONSTRAINT "PK_sign_in_attempts" PRIMARY KEY ("state_hash")
      )`);
    await queryRunner.query(`
      CREATE TABLE "sessions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "person_id" uuid NOT NULL,
        "started_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "last_refreshed_at" TIMESTAMP WITH TIME ZONE,
        "ended_at" TIMESTAMP WITH TIME ZONE,
        "user_agent" text,
        CONSTRAINT "PK_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sessions_person" FOREIGN KEY ("person_id")
          REFERENCES "people"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "IX_sessions_person" ON "sessions" ("person_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "refresh_tokens" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "session_id" uuid NOT NULL,
        "token_hash" text NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "used_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_refresh_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_refresh_tokens_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "FK_refresh_tokens_session" FOREIGN KEY ("session_id")
          REFERENCES "sessions"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "IX_refresh_tokens_session" ON "refresh_tokens" ("session_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "site_tickets" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "token_hash" text NOT NULL,
        "person_id" uuid NOT NULL,
        "site_slug" text NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "redeemed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_site_tickets" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_site_tickets_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "FK_site_tickets_person" FOREIGN KEY ("person_id")
          REFERENCES "people"("id") ON DELETE CASCADE
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "site_tickets"`);
    await queryRunner.query(`DROP INDEX "IX_refresh_tokens_session"`);
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
    await queryRunner.query(`DROP INDEX "IX_sessions_person"`);
    await queryRunner.query(`DROP TABLE "sessions"`);
    await queryRunner.query(`DROP TABLE "sign_in_attempts"`);
    await queryRunner.query(`DROP TABLE "people"`);
  }
}
