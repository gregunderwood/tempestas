import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ApiErrorCode,
  NodeStatus,
  type DeviceRole,
  type RolesLeftWithNoSensor,
  type RolesLeftWithNoSensorRefusal,
} from '@tempestas/domain';
import { DevicesService } from '../devices/devices.service';
import { SensorReadingEntity } from '../readings/models';
import { findLatestSamplesForZone } from '../rules/latest-zone-samples';
import { parseZoneRulesConfig } from '../rules/rules-config';
import { findRolesLeftWithNoSensor } from '../rules/zone-departure';
import { ZoneEntity } from '../zones/models';
import type { NodeEntity } from './models';

// The browser previews this check, but its copy can be stale, so only the server's answer lets a move through.
@Injectable()
export class ZoneDepartureGuard {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zones: Repository<ZoneEntity>,
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    private readonly devices: DevicesService,
  ) {}

  async assertAcknowledged(
    node: NodeEntity,
    acknowledgement: RolesLeftWithNoSensor | undefined,
  ): Promise<void> {
    const departure = await this.findRolesLeftWithNoSensor(node);
    if (departure === null) return;
    if (isAcknowledged(departure, acknowledgement)) return;
    throw new ConflictException({
      code: ApiErrorCode.ZoneMoveLeavesRolesWithoutSensor,
      message: `Moving "${node.slug}" out of ${departure.zoneName} leaves its ${departure.roles.join(', ')} with no sensor, holding their last state; acknowledge that to move it.`,
      details: departure,
    });
  }

  private async findRolesLeftWithNoSensor(
    node: NodeEntity,
  ): Promise<RolesLeftWithNoSensorRefusal | null> {
    const zone = await this.findZoneItFeeds(node);
    if (zone === null) return null;
    const parsed = parseZoneRulesConfig(zone.rulesConfig);
    // The engine evaluates no role in a zone whose rules do not parse, so no role there has a sensor to lose.
    if (!parsed.ok) return null;
    const roles = findRolesLeftWithNoSensor({
      config: parsed.config,
      samples: await findLatestSamplesForZone(this.readings, zone.id),
      movingNodeSlug: node.slug,
      drivenRoles: await this.findDrivenRoles(zone, parsed.config.enabledRoles),
    });
    if (roles.length === 0) return null;
    return { zoneId: zone.id, zoneName: zone.displayName, roles };
  }

  private async findZoneItFeeds(node: NodeEntity): Promise<ZoneEntity | null> {
    if (node.status !== NodeStatus.Admitted || node.zoneId === null) {
      return null;
    }
    return this.zones.findOne({ where: { id: node.zoneId } });
  }

  // As dispatch does: a relay with rules off is a manual override that no rule drives.
  private async findDrivenRoles(
    zone: ZoneEntity,
    ownedRoles: readonly DeviceRole[],
  ): Promise<DeviceRole[]> {
    const relays = await this.devices.findByRoles(zone.id, ownedRoles);
    return relays
      .filter((relay) => relay.rulesEnabled)
      .flatMap((relay) => (relay.role === null ? [] : [relay.role]));
  }
}

function isAcknowledged(
  departure: RolesLeftWithNoSensor,
  acknowledgement: RolesLeftWithNoSensor | undefined,
): boolean {
  if (acknowledgement?.zoneId !== departure.zoneId) return false;
  return haveSameRoles(acknowledgement.roles, departure.roles);
}

function haveSameRoles(
  first: readonly DeviceRole[],
  second: readonly DeviceRole[],
): boolean {
  const firstSet = new Set(first);
  const secondSet = new Set(second);
  return (
    firstSet.size === secondSet.size &&
    [...firstSet].every((role) => secondSet.has(role))
  );
}
