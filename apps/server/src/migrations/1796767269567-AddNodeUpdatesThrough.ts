import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNodeUpdatesThrough1796767269567 implements MigrationInterface {
  name = 'AddNodeUpdatesThrough1796767269567';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "nodes" ADD "updates_through" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "nodes" DROP COLUMN "updates_through"`,
    );
  }
}
