import type { HubSiteGrantAction, HubSiteRole } from '@tempestas/domain';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { PersonEntity } from '../people/models';

/** A greenhouse install the hub can hand people on to, entered by the owner. */
@Entity({ name: 'sites' })
export class SiteEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Also the site's subdomain, so the database holds it to a DNS label. */
  @Column({ type: 'text', unique: true })
  slug!: string;

  @Column({ name: 'display_name', type: 'text' })
  displayName!: string;

  @Column({ name: 'leader_address', type: 'text' })
  leaderAddress!: string;

  @CreateDateColumn({ name: 'entered_at', type: 'timestamptz' })
  enteredAt!: Date;
}

/** A live grant; revoking deletes the row, and the history keeps the record. */
@Entity({ name: 'site_grants' })
export class SiteGrantEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @ManyToOne(() => SiteEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'site_id' })
  site?: SiteEntity;

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string;

  @ManyToOne(() => PersonEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'person_id' })
  person?: PersonEntity;

  /** The database refuses any role but viewer. */
  @Column({ type: 'text' })
  role!: HubSiteRole;

  @Column({ name: 'granted_by_person_id', type: 'uuid', nullable: true })
  grantedByPersonId!: string | null;

  @ManyToOne(() => PersonEntity, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'granted_by_person_id' })
  grantedBy?: PersonEntity | null;

  @CreateDateColumn({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date;
}

@Entity({ name: 'site_grant_events' })
export class SiteGrantEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string;

  @ManyToOne(() => PersonEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'person_id' })
  person?: PersonEntity;

  @Column({ type: 'text' })
  role!: HubSiteRole;

  @Column({ type: 'text' })
  action!: HubSiteGrantAction;

  @Column({ name: 'acted_by_person_id', type: 'uuid', nullable: true })
  actedByPersonId!: string | null;

  @ManyToOne(() => PersonEntity, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'acted_by_person_id' })
  actedBy?: PersonEntity | null;

  @CreateDateColumn({ name: 'acted_at', type: 'timestamptz' })
  actedAt!: Date;
}

/** The hub's last read of a site's /api/health; what it last saw stays when a read fails, beside when it was seen. */
@Entity({ name: 'site_health' })
export class SiteHealthEntity {
  @PrimaryColumn({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @OneToOne(() => SiteEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'site_id' })
  site?: SiteEntity;

  @Column({ name: 'is_reachable', type: 'boolean' })
  isReachable!: boolean;

  @Column({ name: 'checked_at', type: 'timestamptz' })
  checkedAt!: Date;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @Column({ name: 'product_version', type: 'text', nullable: true })
  productVersion!: string | null;

  @Column({ name: 'hub_contract', type: 'text', nullable: true })
  hubContract!: string | null;

  @Column({ name: 'available_release', type: 'text', nullable: true })
  availableRelease!: string | null;

  @Column({ name: 'reports_release', type: 'boolean', default: false })
  reportsRelease!: boolean;
}
