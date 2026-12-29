import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import {
  NodeKind,
  NodeStatus,
  type AgentApp,
  type BoardReport,
  type BoardSettings,
  type NodeCapabilities,
  type NodeConfigLine,
  type NodeConfigSensor,
  type NodeConfigurationOutcome,
  type RefusedPin,
  type NodeUpdateOutcome,
  type UpdatesThrough,
  type UpdateState,
} from '@tempestas/domain';
import { ZoneEntity } from '../zones/models';

@Entity({ name: 'nodes' })
export class NodeEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Immutable: it is the MQTT topic segment and the ACL subject. `displayName` is the editable one.
  @Column({ type: 'text', unique: true })
  slug!: string;

  @Column({ type: 'text', name: 'display_name' })
  displayName!: string;

  @Column({ type: 'text', nullable: true })
  location!: string | null;

  // Display only. Nothing in the server may branch on this.
  @Column({ type: 'enum', enum: NodeKind, default: NodeKind.RaspberryPi })
  kind!: NodeKind;

  // Pending until a human admits it, so a stray ESP32 cannot inject a reading that starts a burner.
  @Column({ type: 'enum', enum: NodeStatus, default: NodeStatus.Pending })
  status!: NodeStatus;

  @Column({ type: 'jsonb' })
  capabilities!: NodeCapabilities;

  @Column({ type: 'text', name: 'agent_name', nullable: true })
  agentName!: string | null;

  @Column({ type: 'text', name: 'agent_version', nullable: true })
  agentVersion!: string | null;

  // A column, not memory, so a node's bounce is detectable across a server restart too.
  @Column({ type: 'text', name: 'boot_id', nullable: true })
  bootId!: string | null;

  // Driven by the retained LWT, persisted so the list view is one query.
  @Column({ type: 'boolean', default: false })
  online!: boolean;

  @Column({ type: 'timestamptz', name: 'last_seen_at', nullable: true })
  lastSeenAt!: Date | null;

  /** What the node reads, sent with its devices' lines; null means no sensor. */
  @Column({ type: 'jsonb', name: 'sensor_settings', nullable: true })
  sensorSettings!: NodeConfigSensor | null;

  /** What a person chose for its buses; null means none was chosen yet. */
  @Column({ type: 'jsonb', name: 'board_settings', nullable: true })
  boardSettings!: BoardSettings | null;

  /** From the hello since contract 1.8; null for a node that reports no board. */
  @Column({ type: 'jsonb', nullable: true })
  board!: BoardReport | null;

  // From the hello: a node run from agent.toml refuses every configuration.
  @Column({ type: 'boolean', name: 'takes_config', default: false })
  takesConfig!: boolean;

  /** From the hello since contract 1.6; null for an older agent, which takes bundles. */
  @Column({ type: 'text', name: 'updates_through', nullable: true })
  updatesThrough!: UpdatesThrough | null;

  @Column({ type: 'integer', name: 'config_revision', nullable: true })
  configRevision!: number | null;

  @Column({ type: 'text', name: 'config_id', nullable: true })
  configId!: string | null;

  /** The node's last SETTINGS_NOT_APPLIED message, cleared by a hello naming a revision or from a restarted agent. */
  @Column({ type: 'text', name: 'settings_problem', nullable: true })
  settingsProblem!: string | null;

  /** What a person chose, in whole seconds; null means the agent's default. */
  @Column({ type: 'integer', name: 'dead_man_s', nullable: true })
  deadManS!: number | null;

  /** From the hello since contract 1.7; an agent.toml may hold a fraction. */
  @Column({
    type: 'double precision',
    name: 'running_dead_man_s',
    nullable: true,
  })
  runningDeadManS!: number | null;

  @Index()
  @Column({ type: 'uuid', name: 'zone_id', nullable: true })
  zoneId!: string | null;

  @ManyToOne(() => ZoneEntity, (zone) => zone.nodes, { onDelete: 'SET NULL' })
  @JoinColumn({ name: 'zone_id' })
  zone!: ZoneEntity | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}

@Entity({ name: 'node_updates' })
@Index('ix_node_updates_node_started', ['nodeId', 'startedAt'])
export class NodeUpdateEntity {
  /** Also the `update` command's id, which the node echoes on every status. */
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'node_id' })
  nodeId!: string;

  @ManyToOne(() => NodeEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'node_id',
    foreignKeyConstraintName: 'fk_node_updates_node',
  })
  node!: NodeEntity;

  @Column({ type: 'text' })
  app!: AgentApp;

  @Column({ type: 'text', name: 'from_version', nullable: true })
  fromVersion!: string | null;

  @Column({ type: 'text', name: 'to_version' })
  toVersion!: string;

  @Column({ type: 'boolean', name: 'is_roll_back' })
  isRollBack!: boolean;

  @Column({ type: 'text', name: 'last_state', nullable: true })
  lastState!: UpdateState | null;

  @Column({ type: 'text' })
  outcome!: NodeUpdateOutcome;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ type: 'timestamptz', name: 'started_at' })
  startedAt!: Date;

  @Column({ type: 'timestamptz', name: 'last_heard_at' })
  lastHeardAt!: Date;

  @Column({ type: 'timestamptz', name: 'finished_at', nullable: true })
  finishedAt!: Date | null;
}

@Entity({ name: 'node_configurations' })
@Index('uq_node_configurations_node_revision', ['nodeId', 'revision'], {
  unique: true,
})
export class NodeConfigurationEntity {
  /** Also the `config` command's id, which the node echoes in its result. */
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'node_id' })
  nodeId!: string;

  @ManyToOne(() => NodeEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'node_id',
    foreignKeyConstraintName: 'fk_node_configurations_node',
  })
  node!: NodeEntity;

  @Column({ type: 'integer' })
  revision!: number;

  @Column({ type: 'jsonb' })
  sensor!: NodeConfigSensor;

  @Column({ type: 'jsonb' })
  lines!: NodeConfigLine[];

  @Column({ type: 'integer', name: 'dead_man_s', nullable: true })
  deadManS!: number | null;

  @Column({ type: 'jsonb', name: 'board_settings', nullable: true })
  boardSettings!: BoardSettings | null;

  @Column({ type: 'text' })
  outcome!: NodeConfigurationOutcome;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ type: 'jsonb', name: 'refused_pins' })
  refusedPins!: RefusedPin[];

  @Column({ type: 'timestamptz', name: 'sent_at' })
  sentAt!: Date;

  @Column({ type: 'timestamptz', name: 'answered_at', nullable: true })
  answeredAt!: Date | null;
}

/** Whether it came back is read from the node's hello, not kept here. */
@Entity({ name: 'node_reboots' })
@Index('ix_node_reboots_node_ordered', ['nodeId', 'orderedAt'])
export class NodeRebootEntity {
  /** Also the `reboot` command's id, which the node acts on once. */
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid', name: 'node_id' })
  nodeId!: string;

  @ManyToOne(() => NodeEntity, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'node_id',
    foreignKeyConstraintName: 'fk_node_reboots_node',
  })
  node!: NodeEntity;

  @Column({ type: 'timestamptz', name: 'ordered_at' })
  orderedAt!: Date;

  @Column({ type: 'text', name: 'host_boot_id_before', nullable: true })
  hostBootIdBefore!: string | null;
}
