import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNodeDeadMan1798344765354 implements MigrationInterface {
  name = 'AddNodeDeadMan1798344765354';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "nodes"
        ADD "dead_man_s"         integer,
        ADD "running_dead_man_s" double precision
    `);
    await queryRunner.query(
      `ALTER TABLE "node_configurations" ADD "dead_man_s" integer`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "node_configurations" DROP COLUMN "dead_man_s"`,
    );
    await queryRunner.query(`
      ALTER TABLE "nodes"
        DROP COLUMN "running_dead_man_s",
        DROP COLUMN "dead_man_s"
    `);
  }
}
