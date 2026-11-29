import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CO2_ENRICHMENT_BUCKET_MINUTES,
  CO2_ENRICHMENT_DEFAULT_DAYS,
  CO2_ENRICHMENT_LONGEST_HELD_MINUTES,
  DeviceRole,
  type Co2EnrichmentQuery,
  type Co2EnrichmentReport,
  type Node,
  type ZoneCo2Enrichment,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { DeviceEntity, PinTransitionEntity } from '../devices/models';
import {
  findRelayTransitionsSince,
  mapSightingsByNode,
} from '../devices/relay-history';
import { buildSpansByLine, type Span } from '../devices/relay-spans';
import { NodesService } from '../nodes/nodes.service';
import {
  ReadingsService,
  type HeldBucketRow,
} from '../readings/readings.service';
import {
  resolveDefaultTimezone,
  resolveZoneDaylight,
} from '../readings/zone-daylight';
import { ZoneEntity } from '../zones/models';
import { summariseZoneCo2Enrichment } from './co2-enrichment';
import { findCo2Target, type Co2Target } from './co2-target';
import {
  findEarliestStart,
  listRecentDaylightPeriods,
  type PeriodWindow,
} from './report-periods';
import type { ReportZone } from './report-zone';

interface EnrichedZone {
  zone: ReportZone;
  target: Co2Target;
  generatorIds: string[];
  /** Null when the zone has no exhaust fan. */
  exhaustFanIds: string[] | null;
  days: PeriodWindow[];
}

interface EnrichmentHistory {
  spans: Span[];
  co2Buckets: HeldBucketRow[];
}

@Injectable()
export class Co2EnrichmentService {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zones: Repository<ZoneEntity>,
    @InjectRepository(DeviceEntity)
    private readonly devices: Repository<DeviceEntity>,
    @InjectRepository(PinTransitionEntity)
    private readonly transitions: Repository<PinTransitionEntity>,
    private readonly nodes: NodesService,
    private readonly readings: ReadingsService,
    private readonly clock: Clock,
    private readonly config: ConfigService,
  ) {}

  async buildCo2Enrichment(
    query: Co2EnrichmentQuery,
  ): Promise<Co2EnrichmentReport> {
    const dayCount = query.days ?? CO2_ENRICHMENT_DEFAULT_DAYS;
    const now = this.clock.now();
    const nodes = await this.nodes.findAll();
    const enrichedZones = await this.findEnrichedZones(nodes, now, dayCount);
    const report = { days: dayCount, generatedAt: now.toISOString() };
    if (enrichedZones.length === 0) return { ...report, zones: [] };

    const history = await this.findHistorySince(
      findEarliestStart(
        enrichedZones.flatMap((enrichedZone) => enrichedZone.days),
        now,
      ),
      enrichedZones.flatMap((enrichedZone) => enrichedZone.zone.nodeIds),
      nodes,
      now,
    );
    return {
      ...report,
      zones: enrichedZones.map((enrichedZone) =>
        summariseZone(enrichedZone, history),
      ),
    };
  }

  private async findEnrichedZones(
    nodes: readonly Node[],
    now: Date,
    dayCount: number,
  ): Promise<EnrichedZone[]> {
    const [zones, devices] = await Promise.all([
      this.zones.find({ order: { slug: 'ASC' } }),
      this.devices.find({ order: { name: 'ASC' } }),
    ]);
    return zones
      .filter((zone) => hasCo2Probe(zone, nodes))
      .map((zone) =>
        this.describeZone(
          zone,
          devices.filter((device) => device.zoneId === zone.id),
          nodes,
          now,
          dayCount,
        ),
      )
      .filter((enrichedZone) => enrichedZone.generatorIds.length > 0);
  }

  private describeZone(
    zone: ZoneEntity,
    zoneDevices: readonly DeviceEntity[],
    nodes: readonly Node[],
    now: Date,
    dayCount: number,
  ): EnrichedZone {
    const daylight = resolveZoneDaylight(
      zone.rulesConfig,
      resolveDefaultTimezone(this.config),
    );
    const exhaustFanIds = listDeviceIdsWithRole(
      zoneDevices,
      DeviceRole.ExhaustFan,
    );
    return {
      zone: {
        id: zone.id,
        slug: zone.slug,
        displayName: zone.displayName,
        timezone: daylight.timezone,
        nodeIds: listZoneNodes(zone, nodes).map((node) => node.slug),
      },
      target: findCo2Target(zone.rulesConfig),
      generatorIds: listDeviceIdsWithRole(zoneDevices, DeviceRole.Co2Generator),
      exhaustFanIds: exhaustFanIds.length > 0 ? exhaustFanIds : null,
      days: listRecentDaylightPeriods(now, daylight, dayCount),
    };
  }

  private async findHistorySince(
    since: Date,
    enrichedNodeSlugs: readonly string[],
    nodes: readonly Node[],
    now: Date,
  ): Promise<EnrichmentHistory> {
    const [transitions, co2Buckets] = await Promise.all([
      findRelayTransitionsSince(this.transitions, since),
      this.readings.bucketHeldReadings({
        window: { from: since, to: now },
        bucketMinutes: CO2_ENRICHMENT_BUCKET_MINUTES,
        longestHeldMinutes: CO2_ENRICHMENT_LONGEST_HELD_MINUTES,
        nodeSlugs: enrichedNodeSlugs,
        metric: 'co2',
      }),
    ]);
    return {
      spans: buildSpansByLine(
        transitions,
        mapSightingsByNode(nodes),
        now,
      ).flat(),
      co2Buckets,
    };
  }
}

function summariseZone(
  enrichedZone: EnrichedZone,
  history: EnrichmentHistory,
): ZoneCo2Enrichment {
  const { zone, exhaustFanIds } = enrichedZone;
  return summariseZoneCo2Enrichment({
    zone,
    targetPpm: enrichedZone.target.targetPpm,
    sensorSource: enrichedZone.target.sensorSource,
    days: enrichedZone.days,
    co2Buckets: history.co2Buckets.filter((bucket) =>
      zone.nodeIds.includes(bucket.nodeId),
    ),
    generatorSpansByDevice: groupSpansByDevice(
      history.spans,
      enrichedZone.generatorIds,
    ),
    exhaustFanSpansByDevice:
      exhaustFanIds === null
        ? null
        : groupSpansByDevice(history.spans, exhaustFanIds),
  });
}

function hasCo2Probe(zone: ZoneEntity, nodes: readonly Node[]): boolean {
  return listZoneNodes(zone, nodes).some((node) =>
    node.capabilities.sensors.some((sensor) => sensor.metrics.includes('co2')),
  );
}

function listZoneNodes(zone: ZoneEntity, nodes: readonly Node[]): Node[] {
  return nodes.filter((node) => node.zoneId === zone.id);
}

function listDeviceIdsWithRole(
  devices: readonly DeviceEntity[],
  role: DeviceRole,
): string[] {
  return devices
    .filter((device) => device.role === role)
    .map((device) => device.id);
}

function groupSpansByDevice(
  spans: readonly Span[],
  deviceIds: readonly string[],
): Span[][] {
  return deviceIds.map((deviceId) =>
    spans.filter((span) => span.deviceId === deviceId),
  );
}
