import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { CalibrationMethod, MetricKey } from '@tempestas/domain';
import { NodeEntity } from '../nodes/models';

// Additive only for now; a gain would be a second column beside this one, defaulting to 1.
@Entity({ name: 'sensor_calibrations' })
@Unique('uq_sensor_calibrations_node_sensor_metric', [
  'nodeId',
  'sensorId',
  'metric',
])
export class SensorCalibrationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'node_id' })
  nodeId!: string;

  @ManyToOne(() => NodeEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({
    name: 'node_id',
    foreignKeyConstraintName: 'fk_sensor_calibrations_node',
  })
  node!: NodeEntity;

  @Column({ type: 'text', name: 'sensor_id' })
  sensorId!: string;

  @Column({ type: 'text' })
  metric!: MetricKey;

  @Column({ type: 'double precision', name: 'additive_offset' })
  additiveOffset!: number;

  @Column({ type: 'text' })
  method!: CalibrationMethod;

  @Column({ type: 'timestamptz', name: 'set_at' })
  setAt!: Date;
}

// Never pruned: a person makes each of these, and each moves what the heater rules see.
@Entity({ name: 'sensor_calibration_changes' })
@Index('ix_sensor_calibration_changes_changed_at', ['changedAt'])
export class SensorCalibrationChangeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'node_id' })
  nodeId!: string;

  @ManyToOne(() => NodeEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({
    name: 'node_id',
    foreignKeyConstraintName: 'fk_sensor_calibration_changes_node',
  })
  node!: NodeEntity;

  @Column({ type: 'text', name: 'sensor_id' })
  sensorId!: string;

  @Column({ type: 'text' })
  metric!: MetricKey;

  @Column({ type: 'double precision', name: 'old_offset', nullable: true })
  oldOffset!: number | null;

  @Column({ type: 'double precision', name: 'new_offset', nullable: true })
  newOffset!: number | null;

  @Column({ type: 'text' })
  method!: CalibrationMethod;

  @Column({ type: 'timestamptz', name: 'changed_at' })
  changedAt!: Date;
}
