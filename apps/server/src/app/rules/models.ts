import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { DeviceRole, StalePolicy } from '@tempestas/domain';
import { ZoneEntity } from '../zones/models';

// One row per stretch, written on the way in and the way out, so a night-long outage is one row.
@Entity({ name: 'stale_sensor_periods' })
@Index('ix_stale_sensor_periods_zone_started', ['zoneId', 'startedAt'])
@Index('ux_stale_sensor_periods_one_open', ['zoneId', 'role'], {
  unique: true,
  where: '"ended_at" IS NULL',
})
export class StaleSensorPeriodEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'zone_id' })
  zoneId!: string;

  @ManyToOne(() => ZoneEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'zone_id',
    foreignKeyConstraintName: 'fk_stale_sensor_periods_zone',
  })
  zone!: ZoneEntity;

  @Column({ type: 'text' })
  role!: DeviceRole;

  /** The policy the rules applied, which a later edit to the zone cannot rewrite. */
  @Column({ type: 'text' })
  policy!: StalePolicy;

  @Column({ type: 'timestamptz', name: 'started_at' })
  startedAt!: Date;

  /** Null while the sensors are still stale. */
  @Column({ type: 'timestamptz', name: 'ended_at', nullable: true })
  endedAt!: Date | null;
}
