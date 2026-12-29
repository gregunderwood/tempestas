import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HubSitesAndGrants1796100000002 implements MigrationInterface {
  name = 'HubSitesAndGrants1796100000002';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "sites" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "slug" text NOT NULL,
        "display_name" text NOT NULL,
        "leader_address" text NOT NULL,
        "entered_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sites" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_sites_slug" UNIQUE ("slug"),
        CONSTRAINT "CHK_sites_slug_is_a_dns_label"
          CHECK ("slug" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
      )`);
    await queryRunner.query(`
      CREATE TABLE "site_grants" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "site_id" uuid NOT NULL,
        "person_id" uuid NOT NULL,
        "role" text NOT NULL,
        "granted_by_person_id" uuid,
        "granted_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_site_grants" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_site_grants_site_person" UNIQUE ("site_id", "person_id"),
        CONSTRAINT "CHK_site_grants_role_is_viewer" CHECK ("role" = 'viewer'),
        CONSTRAINT "FK_site_grants_site" FOREIGN KEY ("site_id")
          REFERENCES "sites"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_site_grants_person" FOREIGN KEY ("person_id")
          REFERENCES "people"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_site_grants_granted_by" FOREIGN KEY ("granted_by_person_id")
          REFERENCES "people"("id") ON DELETE SET NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX "IX_site_grants_person" ON "site_grants" ("person_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "site_grant_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "site_id" uuid NOT NULL,
        "person_id" uuid NOT NULL,
        "role" text NOT NULL,
        "action" text NOT NULL,
        "acted_by_person_id" uuid,
        "acted_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_site_grant_events" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_site_grant_events_role_is_viewer" CHECK ("role" = 'viewer'),
        CONSTRAINT "CHK_site_grant_events_action"
          CHECK ("action" IN ('granted', 'revoked')),
        CONSTRAINT "FK_site_grant_events_site" FOREIGN KEY ("site_id")
          REFERENCES "sites"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_site_grant_events_person" FOREIGN KEY ("person_id")
          REFERENCES "people"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_site_grant_events_acted_by" FOREIGN KEY ("acted_by_person_id")
          REFERENCES "people"("id") ON DELETE SET NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX "IX_site_grant_events_site" ON "site_grant_events" ("site_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IX_site_grant_events_site"`);
    await queryRunner.query(`DROP TABLE "site_grant_events"`);
    await queryRunner.query(`DROP INDEX "IX_site_grants_person"`);
    await queryRunner.query(`DROP TABLE "site_grants"`);
    await queryRunner.query(`DROP TABLE "sites"`);
  }
}
