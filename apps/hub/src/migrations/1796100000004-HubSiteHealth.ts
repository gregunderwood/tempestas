import type { MigrationInterface, QueryRunner } from 'typeorm';

export class HubSiteHealth1796100000004 implements MigrationInterface {
  name = 'HubSiteHealth1796100000004';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "site_health" (
        "site_id" uuid NOT NULL,
        "is_reachable" boolean NOT NULL,
        "checked_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "last_seen_at" TIMESTAMP WITH TIME ZONE,
        "product_version" text,
        "hub_contract" text,
        "available_release" text,
        "reports_release" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_site_health" PRIMARY KEY ("site_id"),
        CONSTRAINT "FK_site_health_site" FOREIGN KEY ("site_id")
          REFERENCES "sites"("id") ON DELETE CASCADE
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "site_health"`);
  }
}
