import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HubSiteTicketSessions1796100000003 implements MigrationInterface {
  name = 'HubSiteTicketSessions1796100000003';

  async up(queryRunner: QueryRunner): Promise<void> {
    // A ticket lives 30 seconds, so any left from before this release are dropped rather than given a session.
    await queryRunner.query(`DELETE FROM "site_tickets"`);
    await queryRunner.query(
      `ALTER TABLE "site_tickets" ADD COLUMN "session_id" uuid NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE "site_tickets" ADD CONSTRAINT "FK_site_tickets_session"
        FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "site_tickets" DROP CONSTRAINT "FK_site_tickets_session"`,
    );
    await queryRunner.query(
      `ALTER TABLE "site_tickets" DROP COLUMN "session_id"`,
    );
  }
}
