import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import {
  ApiErrorCode,
  ZONE_SLUG_PATTERN,
  type NewZoneDefaults,
  type Zone,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { HardwareService } from '../hardware/hardware.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { resolveDefaultTimezone } from '../readings/zone-daylight';
import { parseZoneRulesConfig } from '../rules/rules-config';
import type { CreateZoneDto } from './dto/create-zone.dto';
import { resolveIanaTimezone } from './iana-timezone';
import { ZoneEntity } from './models';
import { buildRulesOffConfig } from './new-zone-config';

const UNIQUE_VIOLATION = '23505';

type NewZoneFields = Pick<ZoneEntity, 'slug' | 'displayName' | 'rulesConfig'>;

@Injectable()
export class ZonesService {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zones: Repository<ZoneEntity>,
    private readonly hardware: HardwareService,
    private readonly realtime: RealtimeGateway,
    private readonly config: ConfigService,
  ) {}

  async findAll(): Promise<Zone[]> {
    const rows = await this.zones.find({ order: { slug: 'ASC' } });
    return rows.map(toZone);
  }

  findNewZoneDefaults(): NewZoneDefaults {
    return { timezone: resolveDefaultTimezone(this.config) };
  }

  async create(request: CreateZoneDto): Promise<Zone> {
    assertIsLeader(this.hardware.isLeader);
    assertIsKebabCase(request.slug);
    const rulesConfig = buildCheckedRulesConfig(
      requireIanaTimezone(request.timezone),
    );
    await this.assertSlugIsFree(request.slug);

    const saved = await this.insertZone({
      slug: request.slug,
      displayName: request.displayName.trim(),
      rulesConfig,
    });
    const zone = toZone(saved);
    this.realtime.publishZoneState(zone);
    return zone;
  }

  // Checked first so the usual clash is a clear 409; the unique constraint still catches a race.
  private async assertSlugIsFree(slug: string): Promise<void> {
    if (await this.zones.existsBy({ slug })) throw buildSlugTakenError(slug);
  }

  private async insertZone(fields: NewZoneFields): Promise<ZoneEntity> {
    try {
      return await this.zones.save(this.zones.create(fields));
    } catch (error) {
      if (isUniqueViolation(error)) throw buildSlugTakenError(fields.slug);
      throw error;
    }
  }
}

function toZone(row: ZoneEntity): Zone {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    rulesConfig: row.rulesConfig,
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Zones are policy, and only the leader writes policy.
function assertIsLeader(isLeader: boolean): void {
  if (isLeader) return;
  throw new ConflictException({
    code: ApiErrorCode.ControllerIsFollower,
    message: 'This server is a follower; only the leader creates zones.',
  });
}

function assertIsKebabCase(slug: string): void {
  if (ZONE_SLUG_PATTERN.test(slug)) return;
  throw new BadRequestException({
    code: ApiErrorCode.ZoneSlugInvalid,
    message: `"${slug}" is not a slug: use lowercase letters and digits joined by single hyphens, such as "seed-room".`,
  });
}

function requireIanaTimezone(name: string): string {
  const timezone = resolveIanaTimezone(name);
  if (timezone !== null) return timezone;
  throw new BadRequestException({
    code: ApiErrorCode.TimezoneUnknown,
    message: `"${name}" is not an IANA timezone name, such as "America/Vancouver".`,
  });
}

// The same check the rules engine applies, so a zone it would refuse is never written.
function buildCheckedRulesConfig(timezone: string): ZoneRulesConfig {
  const parsed = parseZoneRulesConfig(buildRulesOffConfig(timezone));
  if (parsed.ok) return parsed.config;
  throw new InternalServerErrorException({
    code: ApiErrorCode.ValidationFailed,
    message: `A new zone's rules would not parse: ${parsed.errors.join('; ')}`,
  });
}

function buildSlugTakenError(slug: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.ZoneSlugTaken,
    message: `A zone with the slug "${slug}" already exists.`,
  });
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as { code?: unknown } | undefined;
  return driverError?.code === UNIQUE_VIOLATION;
}
