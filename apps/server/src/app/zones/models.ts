import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { RuleTemplateId, ZoneRulesConfig } from '@tempestas/domain';
import { NodeEntity } from '../nodes/models';

// An airspace: rules scope here, not to a node, so a rule can read one end of the greenhouse and drive the other.
@Entity({ name: 'zones' })
export class ZoneEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text', unique: true })
  slug!: string;

  @Column({ type: 'text', name: 'display_name' })
  displayName!: string;

  @Column({ type: 'jsonb', name: 'rules_config' })
  rulesConfig!: ZoneRulesConfig;

  @OneToMany(() => NodeEntity, (node) => node.zone)
  nodes!: NodeEntity[];

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

// Never pruned: a person makes each of these, and each changes what a zone's heaters do.
@Entity({ name: 'zone_rule_changes' })
@Index('ix_zone_rule_changes_zone_changed_at', ['zoneId', 'changedAt'])
export class ZoneRuleChangeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid', name: 'zone_id' })
  zoneId!: string;

  @ManyToOne(() => ZoneEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({
    name: 'zone_id',
    foreignKeyConstraintName: 'fk_zone_rule_changes_zone',
  })
  zone!: ZoneEntity;

  @Column({ type: 'text' })
  template!: RuleTemplateId;

  @Column({ type: 'jsonb', name: 'rules_config_before' })
  rulesConfigBefore!: unknown;

  @Column({ type: 'jsonb', name: 'rules_config_after' })
  rulesConfigAfter!: ZoneRulesConfig;

  @Column({ type: 'text', name: 'changed_from' })
  changedFrom!: string;

  @Column({ type: 'timestamptz', name: 'changed_at' })
  changedAt!: Date;
}
