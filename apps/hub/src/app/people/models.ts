import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity({ name: 'people' })
export class PersonEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Stored lower-cased, so an invitation matches however the provider spells it. */
  @Column({ type: 'text', unique: true })
  email!: string;

  /** The provider's id for the account that first signed in; a later sign-in must match it. */
  @Column({ type: 'text', nullable: true })
  subject!: string | null;

  @Column({ name: 'display_name', type: 'text', nullable: true })
  displayName!: string | null;

  @Column({ name: 'is_owner', type: 'boolean', default: false })
  isOwner!: boolean;

  @Column({ name: 'invited_by_person_id', type: 'uuid', nullable: true })
  invitedByPersonId!: string | null;

  @ManyToOne(() => PersonEntity, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'invited_by_person_id' })
  invitedBy?: PersonEntity | null;

  @CreateDateColumn({ name: 'invited_at', type: 'timestamptz' })
  invitedAt!: Date;

  @Column({ name: 'first_signed_in_at', type: 'timestamptz', nullable: true })
  firstSignedInAt!: Date | null;

  @Column({ name: 'last_signed_in_at', type: 'timestamptz', nullable: true })
  lastSignedInAt!: Date | null;
}
