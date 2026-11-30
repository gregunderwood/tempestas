import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import {
  NODE_HEALTH_DEFAULT_DAYS,
  NODE_HEALTH_GAP_MINUTES,
  NodeStatus,
  NodeUpdateOutcome,
  type Node,
  type NodeHealthQuery,
  type NodeHealthReport,
  type ZoneStaleSensorPeriods,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { MILLISECONDS_PER_DAY } from '../common/time-units';
import { NodeUpdateEntity } from '../nodes/models';
import { NodesService } from '../nodes/nodes.service';
import { SensorReadingEntity } from '../readings/models';
import { StaleSensorPeriodEntity } from '../rules/models';
import { findStaleSensorPeriodsOverlapping } from '../rules/stale-sensor-period-history';
import {
  findNodeReadingSpans,
  findReadingBreaks,
} from '../readings/reading-breaks';
import type { ReadingWindow } from '../readings/reading-window';
import {
  resolveDefaultTimezone,
  resolveZoneDaylight,
} from '../readings/zone-daylight';
import { ZoneEntity } from '../zones/models';
import {
  summariseNodeHealth,
  summariseStaleSensorPeriods,
  type HealthNode,
  type HealthZone,
  type NodeVersionChange,
} from './node-health';

@Injectable()
export class NodeHealthService {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zones: Repository<ZoneEntity>,
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    @InjectRepository(NodeUpdateEntity)
    private readonly updates: Repository<NodeUpdateEntity>,
    @InjectRepository(StaleSensorPeriodEntity)
    private readonly staleSensorPeriods: Repository<StaleSensorPeriodEntity>,
    private readonly nodes: NodesService,
    private readonly clock: Clock,
    private readonly config: ConfigService,
  ) {}

  async buildNodeHealth(query: NodeHealthQuery): Promise<NodeHealthReport> {
    const days = query.days ?? NODE_HEALTH_DEFAULT_DAYS;
    const now = this.clock.now();
    const window = {
      from: new Date(now.getTime() - days * MILLISECONDS_PER_DAY),
      to: now,
    };
    const zones = await this.zones.find({ order: { slug: 'ASC' } });
    const [nodes, breaks, readingSpans, versionChanges, zoneStalePeriods] =
      await Promise.all([
        this.findHealthNodes(zones),
        findReadingBreaks(this.readings, window, NODE_HEALTH_GAP_MINUTES),
        findNodeReadingSpans(this.readings, window),
        this.findVersionChanges(window),
        this.findZoneStaleSensorPeriods(zones, window),
      ]);
    return {
      days,
      generatedAt: now.toISOString(),
      nodes: summariseNodeHealth({
        nodes,
        breaks,
        readingSpans,
        versionChanges,
        gapMinutes: NODE_HEALTH_GAP_MINUTES,
        now,
      }),
      zones: zoneStalePeriods,
    };
  }

  private async findHealthNodes(
    zones: readonly ZoneEntity[],
  ): Promise<HealthNode[]> {
    const nodes = await this.nodes.findAll();
    return nodes
      .filter((node) => node.status === NodeStatus.Admitted)
      .sort((first, second) => first.slug.localeCompare(second.slug))
      .map((node) => ({
        nodeId: node.slug,
        nodeName: node.displayName,
        timezone: this.resolveTimezone(node, zones),
        hasSensors: node.capabilities.sensors.length > 0,
      }));
  }

  // History, not control: a node with no zone still gets the deployment's timezone.
  private resolveTimezone(node: Node, zones: readonly ZoneEntity[]): string {
    const zone = zones.find((candidate) => candidate.id === node.zoneId);
    return this.resolveZoneTimezone(zone);
  }

  private resolveZoneTimezone(zone: ZoneEntity | undefined): string {
    return resolveZoneDaylight(
      zone?.rulesConfig,
      resolveDefaultTimezone(this.config),
    ).timezone;
  }

  private async findZoneStaleSensorPeriods(
    zones: readonly ZoneEntity[],
    window: ReadingWindow,
  ): Promise<ZoneStaleSensorPeriods[]> {
    const periods = await findStaleSensorPeriodsOverlapping(
      this.staleSensorPeriods,
      window,
    );
    const healthZones: HealthZone[] = zones.map((zone) => ({
      zoneId: zone.id,
      zoneName: zone.displayName,
      timezone: this.resolveZoneTimezone(zone),
    }));
    return summariseStaleSensorPeriods(healthZones, periods);
  }

  private async findVersionChanges(
    window: ReadingWindow,
  ): Promise<NodeVersionChange[]> {
    const healthyUpdates = await this.updates.find({
      where: {
        outcome: NodeUpdateOutcome.Healthy,
        finishedAt: MoreThanOrEqual(window.from),
      },
      relations: { node: true },
    });
    return healthyUpdates.filter(hasFinished).map((update) => ({
      nodeId: update.node.slug,
      fromVersion: update.fromVersion,
      toVersion: update.toVersion,
      isRollBack: update.isRollBack,
      at: update.finishedAt.toISOString(),
    }));
  }
}

type FinishedUpdate = NodeUpdateEntity & { finishedAt: Date };

// The query already requires finishedAt; this only tells the compiler so.
function hasFinished(update: NodeUpdateEntity): update is FinishedUpdate {
  return update.finishedAt !== null;
}
