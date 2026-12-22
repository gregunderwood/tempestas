import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A calibration is an additive offset per node, sensor and metric, applied at ingest. Each
 * reading keeps what the sensor said beside the corrected value, so a calibration can be checked
 * or redone later. Reverting drops the calibrations and the raw values, and readings go back to
 * what the sensors say from the next one on.
 */
export class AddSensorCalibrations1797909521564 implements MigrationInterface {
  name = 'AddSensorCalibrations1797909521564';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "sensor_calibrations" (
        "id"              uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
        "node_id"         uuid             NOT NULL,
        "sensor_id"       text             NOT NULL,
        "metric"          text             NOT NULL,
        "additive_offset" double precision NOT NULL,
        "method"          text             NOT NULL,
        "set_at"          timestamptz      NOT NULL,
        CONSTRAINT "uq_sensor_calibrations_node_sensor_metric" UNIQUE ("node_id", "sensor_id", "metric"),
        CONSTRAINT "fk_sensor_calibrations_node" FOREIGN KEY ("node_id")
          REFERENCES "nodes" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "sensor_calibration_changes" (
        "id"         uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
        "node_id"    uuid             NOT NULL,
        "sensor_id"  text             NOT NULL,
        "metric"     text             NOT NULL,
        "old_offset" double precision,
        "new_offset" double precision,
        "method"     text             NOT NULL,
        "changed_at" timestamptz      NOT NULL,
        CONSTRAINT "fk_sensor_calibration_changes_node" FOREIGN KEY ("node_id")
          REFERENCES "nodes" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "ix_sensor_calibration_changes_changed_at"
        ON "sensor_calibration_changes" ("changed_at")
    `);
    await queryRunner.query(`
      ALTER TABLE "sensor_readings"
        ADD "raw_temperature" double precision,
        ADD "raw_humidity" double precision,
        ADD "raw_co2" integer
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "sensor_readings"
        DROP COLUMN "raw_co2",
        DROP COLUMN "raw_humidity",
        DROP COLUMN "raw_temperature"
    `);
    await queryRunner.query(`DROP TABLE "sensor_calibration_changes"`);
    await queryRunner.query(`DROP TABLE "sensor_calibrations"`);
  }
}
